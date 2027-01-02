"""Finds what is probably wrong in the rows of an Excel file (IM-5). Changes nothing."""

import re
from collections import defaultdict
from collections.abc import Iterable, Iterator
from difflib import SequenceMatcher
from typing import Any

from app.routers.classify import book_match

Row = dict[str, Any]
Issue = dict[str, Any]

MANY_COPIES = 20
MIN_RUN = 3
MIN_SERIES = 5
# shortcut: in a title with more spellings than this, only the first ones are compared. Raise it
# when a real file has such a title: the time grows with the square.
MAX_SPELLINGS = 10
MAX_PLACES = 20  # How many earlier places a pasted run is compared with. They may all be the same.
MAX_COMPARED = 100  # Letters of an author or a publisher.

_NUMBER = re.compile(
    r"[\s,#(-]*(?:\b(?:volume|vol|v|book|no)\b\.?)?[\s#]*(?<!\d)\d{1,3}(?:\s*[-\u2013&]\s*\d{1,3})*\)?$"
)
_MARKS = re.compile(r"[*\\<>{}^~]")
# What is left when UTF-8 was read as another encoding, and the sign for a lost letter.
_BROKEN = re.compile("\ufffd|\u00e2\u20ac|[\u00c2\u00c3][\u0080-\u00bf]")
# With its end as in "children's" and "you're", but "O'Brien" is two.
_WORD = re.compile(r"[^\W\d_]+(?:['\u2019][^\W\d_]{1,2}(?![^\W\d_]))*")
_ROMAN = re.compile(r"(?:WW)?[IVX]{2,}")
_AFTER_DIGIT = re.compile(r"\d['\u2019]?$")
_VOWEL = re.compile(r"[aeiouy]|[^\x00-\x7f]", re.IGNORECASE)
_ENDINGS = frozenset("st nd rd th s".split())  # Of numbers, as in "1st" and "90's".
_SHORT = frozenset("mr mrs ms dr jr sr st".split())  # Without a vowel, but no abbreviations.
_SMALL = frozenset("a an and as at but by for from in of on or the to with".split())


def find_issues(blocks: list[dict[str, Any]]) -> list[Issue]:
    """In the order in which the owner sees them. Rows that are left out have none."""
    lists = [[row for row in block["rows"] if not row["skip"]] for block in blocks]
    bad = [row for rows in lists for row in rows if row["problem"]]
    lists = [[row for row in rows if not row["problem"]] for rows in lists]
    rows = [row for good in lists for row in good]
    pasted = list(_pasted(rows, [block["heading"] for block in blocks]))
    later = {id(row) for run in pasted for row in run["of"]}
    return [
        *(
            _issue(kind, [row], row["problem"]["fix"], row["problem"]["text"])
            for kind in ("title", "text", "copies")
            for row in bad
            if row["problem"]["kind"] == kind
        ),
        *(_issue("pasted", run["of"], {"skip": True}, run["text"]) for run in pasted),
        *(
            issue
            for block, good in zip(blocks, lists, strict=True)
            for issue in _series(block["rows"], good)
        ),
        *_alike(rows),
        *_repeated(row for row in rows if id(row) not in later),
        *_marks(rows),
        *_capitals(rows),
        *(_issue("many", [row]) for row in rows if row["copies"] >= MANY_COPIES),
        *(_issue("author", [row]) for row in rows if not row["author"]),
    ]


def _issue(
    kind: str, rows: list[Row], fix: dict[str, Any] | None = None, text: str | None = None
) -> Issue:
    """`fix` is the suggestion for each of the rows."""
    shown = []
    for row in rows:
        line = {
            name: row[name] for name in ("block", "row", "title", "author", "publisher", "copies")
        }
        shown.append(line | {"fix": fix} if fix else line)
    return {"kind": kind, "rows": shown} | ({"text": text} if text else {})


def _pasted(rows: list[Row], names: list[str]) -> Iterator[dict[str, Any]]:
    """Rows that were pasted twice: the same books in the same order as earlier in the file."""
    keys = [(row["block"], row["key"]) for row in rows]
    places = defaultdict(list)  # Where three different books in a row come.

    def three(i: int) -> tuple:
        part = keys[i : i + MIN_RUN]
        books = tuple(key for _, key in part)
        return (
            books if len({list_ for list_, _ in part}) == 1 and len(set(books)) == MIN_RUN else ()
        )

    known = i = 0
    while i <= len(keys) - MIN_RUN:
        for k in range(known, i - MIN_RUN + 1):
            if (books := three(k)) and len(places[books]) < MAX_PLACES:
                places[books].append(k)
        known = max(known, i - MIN_RUN + 1)
        longest = start = 0
        for k in places.get(three(i), ()):
            # How far the lists go on.
            n = MIN_RUN
            while (
                k + n < i
                and i + n < len(keys)
                and keys[k + n] == (keys[k][0], keys[i + n][1])
                and keys[i + n][0] == keys[i][0]
            ):
                n += 1
            if n > longest:
                longest, start = n, k
        if longest:
            old = rows[start : start + longest]
            of = rows[i : i + longest]
            text = f"Rows {of[0]['row']} to {of[-1]['row']} repeat rows {old[0]['row']} to "
            text += f"{old[-1]['row']}"
            if old[0]["block"] != of[0]["block"]:
                text += f" of the list {names[old[0]['block']].partition('(')[0].strip()}"
            yield {"of": of, "text": f"{text}."}
        i += longest or 1


def _stem(title: str) -> str:
    """The name of a series without the number of the book, or "" when there is no number."""
    end = title[-40:]  # Longer titles would make the search slow.
    found = _NUMBER.search(end)
    return title[: len(title) - len(end) + found.start()] if found else ""


def _mixed(books: Iterable[tuple[str, str]]) -> dict[str, set[str]]:
    """The series of these titles that have more than one author, with those authors."""
    titles, authors = defaultdict(set), defaultdict(set)
    for title, author in books:
        if stem := _stem(title):
            titles[stem].add(title)
            if author:
                authors[stem].add(author)
    return {
        stem: authors[stem]
        for stem, found in titles.items()
        if len(found) >= MIN_SERIES and len(authors[stem]) > 1
    }


def _series(all_rows: list[Row], rows: list[Row]) -> list[Issue]:
    """Series with several authors: probably only the titles were sorted, not their authors."""
    now = _mixed(row["key"][:2] for row in rows)
    # As the file has it: a correct series does not show that its old authors are wrong elsewhere.
    before = _mixed(row["was"][:2] for row in all_rows if row["was"])
    doubtful = set().union(*now.values(), *before.values())
    found = defaultdict(list)
    for row in rows:
        title, author = row["key"][:2]
        stem = _stem(title)
        if stem in now:
            found[stem].append(row)
        elif author in doubtful and not row["author_fixed"] and stem not in before:
            found[stem or title].append(row)
    return [
        _issue(
            "series",
            of,
            text=f"The books of this series have {len(now[name])} different authors."
            if name in now
            else "This author also stands in another series of this list, among other authors.",
        )
        for name, of in found.items()
    ]


def _near(a: str, b: str) -> bool:
    if not a or not b or a in b or b in a:
        return True
    match = SequenceMatcher(None, a[:MAX_COMPARED], b[:MAX_COMPARED])
    # The quick ones are never too low, and save most of the time.
    return (
        match.real_quick_ratio() >= 0.85 and match.quick_ratio() >= 0.85 and match.ratio() >= 0.85
    )


def _alike(rows: list[Row]) -> Iterator[Issue]:
    """The same title with an author and a publisher that are written in several ways."""
    titles = defaultdict(lambda: defaultdict(list))
    for row in rows:
        title, *details = row["key"]
        titles[title][tuple(details)].append(row)
    for spellings in titles.values():
        names = list(spellings)[:MAX_SPELLINGS]
        near = {
            a: {b for b in names if a != b and _near(a[0], b[0]) and _near(a[1], b[1])}
            for a in (names if len(names) > 1 else ())
        }
        while near:
            group, todo = set(), [next(iter(near))]
            while todo:
                name = todo.pop()
                if name not in group:
                    group.add(name)
                    todo += near[name]
            linked = {name: near.pop(name) for name in group}
            if len(group) < 2:
                continue
            of = [row for name in names if name in group for row in spellings[name]]
            of.sort(key=lambda row: (row["block"], row["row"]))
            # A blank author can belong to two different ones: then nobody can say which.
            if any(len(others) < len(group) - 1 for others in linked.values()):
                yield _issue("alike", of, text="These may be different books. Compare them first.")
                continue
            issue = _issue("alike", of)
            for i, name in enumerate(("author", "publisher"), start=1):
                # Without marks: the suggestion to remove them would make the rows differ again.
                fullest = max((_without_marks(row[name]) for row in of), key=len)
                key = book_match(fullest)
                for row, line in zip(of, issue["rows"], strict=True):
                    if row["key"][i] != key:
                        line.setdefault("fix", {})[name] = fullest
            yield issue


def _repeated(rows: Iterable[Row]) -> Iterator[Issue]:
    books = defaultdict(list)
    for row in rows:
        books[row["key"]].append(row)
    for of in books.values():
        if len(of) > 1:
            copies = sum(row["copies"] for row in of)
            yield _issue("repeated", of, text=f"One book with {copies:,} copies.")


def _repaired(text: str) -> str:
    """Undoes a wrong encoding. Other texts do not become valid UTF-8 and stay."""
    try:
        return b"".join(c.encode("cp1252" if ord(c) > 255 else "latin-1") for c in text).decode()
    except UnicodeError:
        return text


def _without_marks(text: str) -> str:
    return " ".join(_MARKS.sub("", _repaired(text).replace("_", " ")).split())


def _marks(rows: list[Row]) -> Iterator[Issue]:
    for row in rows:
        clean = {name: _without_marks(row[name]) for name in ("title", "author", "publisher")}
        fix = {name: text for name, text in clean.items() if text != row[name]}
        if not any(c.isalpha() for c in clean["title"]):
            yield _issue("marks", [row], text="The title has no letters.")
        elif any(_BROKEN.search(text) for text in clean.values()):
            yield _issue("marks", [row], text="Some letters are damaged.")
        elif fix:
            yield _issue("marks", [row], fix)


def _capitals(rows: list[Row]) -> Iterator[Issue]:
    for row in rows:
        fix = {
            name: text
            for name in ("title", "author")
            if (_only_capitals(row[name]) or (name == "title" and row[name].islower()))
            and (text := _title_case(row[name])) != row[name]  # "VIII" has to stay.
        }
        if fix:
            yield _issue("capitals", [row], fix)


def _only_capitals(text: str) -> bool:
    return text.isupper() and sum(c.isupper() for c in text) >= 4


def _title_case(text: str) -> str:
    """Capitals at the start of the words, except in the small ones inside a title."""

    def word(found: re.Match) -> str:
        old, low, before = found[0], found[0].lower(), text[: found.start()]
        if _ROMAN.fullmatch(old):
            return old
        vowel = _VOWEL.search(old)
        if _AFTER_DIGIT.search(before[-2:]) and (vowel or low in _ENDINGS):
            return low
        if old.isupper() and not vowel and low not in _SHORT:
            return old  # "DVD"
        inside = before and not before.rstrip().endswith((":", "."))
        return low if inside and low in _SMALL else old.capitalize()

    return _WORD.sub(word, text)
