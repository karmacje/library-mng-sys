"""What is flagged in an Excel file, and the changes that the owner makes before the import."""

import json
import random
import time
from datetime import date

import pytest

from app.import_check import find_issues
from app.routers import imports
from tests.test_import import (
    MANGA,
    SPECULATIVE,
    body,
    books,
    imported,
    issues,
    post,
    preview,
    send,
    workbook,
)
from tests.test_save import counts, refused

TODAY = date.today()


def find(*rows, fixes=(), other=()):
    """The issues of one list, without those about a missing author. Its first book is in row 3."""
    file = workbook({"A": {"Manga (new)": rows} | ({"Graphics": other} if other else {})})
    found = find_issues(imports.load(body(file, *fixes))[0])
    return [issue for issue in found if issue["kind"] != "author"]


def kinds(found):
    return [(issue["kind"], [row["row"] for row in issue["rows"]]) for issue in found]


def suggestions(found):
    return [{k: v for k, v in row.get("fix", {}).items()} for i in found for row in i["rows"]]


def series(name, numbers, author):
    return [(f"{name} {n}", author) for n in numbers]


def fixes_of(found):
    """Every suggestion, as the app sends it back."""
    sent = {}
    for issue in found:
        for row in issue["rows"]:
            if "fix" in row:
                place = (row["block"], row["row"])
                sent.setdefault(place, {"block": place[0], "row": place[1]}).update(row["fix"])
    return list(sent.values())


PASTED = [("Oak", "Ann"), ("Elm", "Ben"), ("Fir", "Cy"), ("Yew", "Di")]
FLAGGED = {
    "title": ([(None, "Ann")], [3], [{}]),
    "text": ([(date(TODAY.year, 5, 4), "Ann")], [3], [{"title": "May 4"}]),
    "copies": ([("Oaks", "Ann", "", "V.2")], [3], [{"title": "Oaks V. 2", "copies": 1}]),
    "pasted": ([*PASTED, ("Ash", "Ed"), *PASTED], [8, 9, 10, 11], [{"skip": True}] * 4),
    "series": (
        [*series("Sky", range(1, 5), "Ann"), ("Sky Vol. 5", "Ben"), ("Moon", "Cy")],
        [3, 4, 5, 6, 7],
        [{}] * 5,
    ),
    "alike": (
        [("Oak", "J. Reed"), ("OAK:", "Jane J. Reed"), ("Oak", "", "Hill")],
        [3, 4, 5],
        [
            {"author": "Jane J. Reed", "publisher": "Hill"},
            {"publisher": "Hill"},
            {"author": "Jane J. Reed"},
        ],
    ),
    "repeated": ([("Oak", "Ann", "", 2), ("Elm", "Ben"), ("OAK:", "ann")], [3, 5], [{}] * 2),
    "marks": (
        [(" *Oak\\s*", "Zo\u00c3\u00ab_Reed", "<Hill>")],
        [3],
        [{"title": "Oaks", "author": "Zoë Reed", "publisher": "Hill"}],
    ),
    "capitals": (
        [("THE CHILDREN'S E-BOOK OF OAKS: A GUIDE, PART IV", "SEAN O'BRIEN")],
        [3],
        [{"title": "The Children's E-Book of Oaks: A Guide, Part IV", "author": "Sean O'Brien"}],
    ),
    "many": ([("Oak", "Ann", "", 20)], [3], [{}]),
}


@pytest.mark.parametrize("kind", FLAGGED)
def test_kinds(kind):
    rows, flagged, fixes = FLAGGED[kind]
    found = find(*rows)
    assert kinds(found) == [(kind, flagged)]
    assert suggestions(found) == fixes


def test_more_of_each_kind():
    assert suggestions(find((date(1969, 7, 20), "Ann"))) == [{"title": "July 20, 1969"}]
    # Two dates of one year: Excel added it when they were typed.
    old = find((date(2019, 7, 20), "Ann"), (date(2019, 5, 4), "Ben"))
    assert suggestions(old) == [{"title": "July 20"}, {"title": "May 4"}]
    assert suggestions(find(("Oak", date(2019, 5, 4)), ("x" * 1001,))) == [{}, {}]
    assert suggestions(find(("Oak", "Ann", "", 1.5), ("Oak", "Ann", "", 0))) == [{}, {}]
    for title in ("1984", "Caf\ufffd"):  # Nobody knows what was there.
        assert [(i["kind"], *suggestions([i])) for i in find((title, "Ann"))] == [("marks", {})]
    assert suggestions(find(("the oak at home",))) == [{"title": "The Oak at Home"}]
    blocks, _ = imports.load(body(workbook({"A": {"Manga": [("Oak",), ("Elm", "Ann")]}})))
    assert kinds(find_issues(blocks)) == [("author", [3])]

    # Books that are not by one author, but the blank one can be by both.
    both = find(("Oak", "Ann Reed"), ("Oak", "Ben Hill"), ("Oak", ""))
    assert (kinds(both), suggestions(both)) == ([("alike", [3, 4, 5])], [{}] * 3)
    # The same rows in the list beside it, which comes later in the file.
    [beside] = find(("Ash", "Ed"), *PASTED, other=PASTED)
    assert (beside["kind"], {row["block"] for row in beside["rows"]}) == ("pasted", {1})
    assert beside["text"] == "Rows 3 to 6 repeat rows 4 to 7 of the list Manga."


def test_capitals_beside_numbers_and_abbreviations():
    for title, better in (
        ("THE 1ST AND 2ND WORLD", "The 1st and 2nd World"),
        ("SONGS OF THE 90'S IN 3D", "Songs of the 90's in 3D"),
        ("WWII ON DVD AND CD-ROM", "WWII on DVD and CD-Rom"),
        ("DR. FOX AND MRS. HEN", "Dr. Fox and Mrs. Hen"),
        ("html for mr fox", "Html for Mr Fox"),
    ):
        assert suggestions(find((title, "Ann"))) == [{"title": better}]
        assert find((better, "Ann")) == []
    assert find(("HTML DVD", "Ann"), ("1st", "Ben")) == []  # Nothing better is known.


def test_right_rows_are_not_flagged():
    for rows in (
        [
            ("McKay's iPhone & NASA", "AJ Ng"),
            ("O", "U2"),
            ("樹の本", "林"),
            ("1984 and 7", "É. Ôé"),
        ],
        [("Oak", "Ann Reed"), ("Oak", "Ben Hill")],  # Two different books.
        [*series("Sky", range(1, 9), "Ann"), ("Moon", "Ann"), ("Sky 9", "")],
        [*series("Sky", range(1, 5), "Ann"), *series("Sun", range(1, 5), "Ben"), ("Sky", "Ben")],
        [("Oak", "Ann", "", 19), ("VIII", "Ben"), ("50 to 60", "Cy")],
    ):
        assert kinds(find(*rows)) == [], rows
    # Two rows are no pasted run, and neither is one book that stands there many times.
    assert [kind for kind, _ in kinds(find(*PASTED[:2], *PASTED[:2]))] == ["repeated"] * 2
    assert kinds(find(*[("Oak", "Ann")] * 9)) == [("repeated", list(range(3, 12)))]


def test_series_with_sorted_titles():
    """Only the titles were sorted, so the other books of these authors are doubtful too."""
    rows = [
        *series("Sky", range(1, 6), "Ann"),  # Rows 3 to 7.
        ("Sky 6", "Ben"),
        *series("Sun", range(1, 4), "Ben"),  # Rows 9 to 11.
        ("Moon", "Cy"),
    ]
    found = find(*rows)
    assert kinds(found) == [("series", [3, 4, 5, 6, 7, 8]), ("series", [9, 10, 11])]
    # The first series is right now. That does not make the second one right.
    first = [{"block": 0, "row": row, "author": "Ben"} for row in range(3, 9)]
    assert kinds(find(*rows, fixes=first)) == [("series", [9, 10, 11])]
    second = [{"block": 0, "row": row, "author": "Ann"} for row in range(9, 12)]
    assert find(*rows, fixes=first + second) == []


def test_suggestions():
    """Each one, sent back as a fix, removes its issue."""
    for kind, (rows, _, fixes) in FLAGGED.items():
        if any(fixes):
            left = kinds(find(*rows, fixes=fixes_of(find(*rows))))
            # The same book three times is right: the copies are added up.
            assert left == ([("repeated", [3, 4, 5])] if kind == "alike" else []), kind


def test_all_suggestions_come_to_an_end():
    """Used again and again, also where several are for the same text."""
    titles = ["Oak", "*Oak*", "OAKS AT HOME", "Oaks_at home", "the oak", None, TODAY]
    names = ["Ann Reed", "Ann *Reed*", "ANN REED", "Ann Rede", "A^nn_Reed**", ""]
    houses = ["", "", "Hill", "Hill*", "HILL HOUSE", "***", "Hill\ufffd"]
    copies = [None, 2, "V. 1", "Vol 2", "a few"]
    for seed in range(40):
        pick = random.Random(seed).choice
        rows = [(pick(titles), pick(names), pick(houses), pick(copies)) for _ in range(12)]
        rows += rows[:4]
        sent, rounds = {}, 0
        while new := fixes_of(find(*rows, fixes=list(sent.values()))):
            for fix in new:
                sent.setdefault((fix["block"], fix["row"]), {}).update(fix)
            rounds += 1
            assert rounds <= 5, seed


def test_too_many_copies_together(owner, admin):
    """The title is named, because the rows can be far from each other."""
    rows = [("Elm", "Ann", "", 1_000_000), ("Oak", "Ann", "", 999_999), ("OAK", "Ann", "", 2)]
    file = workbook({"A": {"Manga": rows}})
    error = refused(send(owner, file, MANGA), 422, "invalid_input")
    assert error["message"] == (
        "The copies of “OAK” add up to more than 1,000,000. Correct them first."
    )
    assert counts(admin) == (0, 0, 0)
    less = [{"block": 0, "row": 5, "copies": 1}]
    assert imported(send(owner, file, MANGA, fixes=less))["copies"] == 2_000_000


def test_fixed_import(owner, admin):
    file = workbook(
        {
            "A": {
                "Manga": [(None, "Ann"), ("OAKS", "Ben"), ("Elm", "Cy", None, "V. 1"), ("Fir",)],
                "Graphics": [("Yew", "Di", None, 3), ("Ash", "Ed")],
            }
        }
    )
    before = preview(owner, file)
    assert [(b["new"], b["problems"], b["skipped"]) for b in before["blocks"]] == [
        (2, 2, 0),
        (2, 0, 0),
    ]
    fixes = [
        {"block": 0, "row": 3, "title": " Rowan  tree ", "publisher": "Hill"},
        {"block": 0, "row": 4, "title": "Oaks", "copies": 4},
        {"block": 0, "row": 6, "skip": True},
        {"block": 1, "row": 3, "title": "Ash", "author": "Ed"},
        {"block": 1, "row": 4, "author": "ED"},
    ]
    reply = preview(owner, file, *fixes)
    keys = "rows new in_catalog repeated problems skipped".split()
    assert [tuple(b[key] for key in keys) for b in reply["blocks"]] == [
        (4, 2, 0, 0, 1, 1),
        (2, 1, 0, 1, 0, 0),
    ]
    assert (reply["copies"], reply["no_publisher"]) == (9, 3)
    assert issues(reply, "title", "capitals", "author") == []
    assert counts(admin) == (0, 0, 0)

    done = imported(send(owner, file, MANGA, SPECULATIVE, fixes=fixes))
    assert done == {"books": 3, "copies": reply["copies"], "in_catalog": 0}
    assert books(admin) == [
        ("Ash", "Ed", "", 4, SPECULATIVE),
        ("Oaks", "Ben", "", 4, MANGA),
        ("Rowan tree", "Ann", "Hill", 1, MANGA),
    ]


def test_changed(owner):
    """Each row with a fix, as the file has it, so that the owner can take the fix back."""
    file = workbook({"A": {"Manga": [("OAKS", "Ben"), ("Elm", None, None, "V. 1"), ("Fir", "Cy")]}})
    assert preview(owner, file)["changed"] == []
    skip = {"block": 0, "row": 5, "skip": True}
    titled = {"block": 0, "row": 3, "title": "Oaks"}
    reply = preview(owner, file, skip, titled, {"block": 0, "row": 4, "copies": 1, "author": ""})
    blank = {"publisher": "", "block": 0}
    assert reply["changed"] == [
        blank | {"row": 3, "title": "OAKS", "author": "Ben", "copies": 1, "fix": {"title": "Oaks"}},
        blank
        | {"row": 4, "title": "Elm", "author": "", "copies": None}
        | {"fix": {"copies": 1, "author": ""}}
        | {
            "text": "\u201cV. 1\u201d stands under Copies. "
            "It should be a whole number from 1 to 1,000,000."
        },
        blank | {"row": 5, "title": "Fir", "author": "Cy", "copies": 1, "fix": {"skip": True}},
    ]


def test_bad_fixes(owner, admin):
    file = workbook({"A": {"Manga": [("Oak", "Ann"), (None, None), ("Elm", "Ben")]}})
    good = {"block": 0, "row": 3}
    for fixes, words in [
        ([{"block": 0, "row": 2}], "Row 2 of list 1 is changed, but it is not in this file"),
        ([{"block": 0, "row": 4}], "not in this file"),  # An empty row.
        ([{"block": 1, "row": 3}], "not in this file"),
        ([good, good], "Two changes are for the same row"),
        ([good | {"title": "x" * 1001}], "1,000 characters"),
        ([good | {"title": "\ud800"}], "not valid text"),
        ([good | {"title": None}], "title"),
        ([good | {"copies": 0}], "copies"),
        ([good | {"copies": 1_000_001}], "copies"),
        ([good | {"copies": "2"}], "copies"),
        ([good | {"copies": True}], "copies"),
        ([good | {"skip": 1}], "skip"),
        ([good | {"price": 1}], "price"),
        ([good | {str(i): 1 for i in range(30)}], "Reload the page"),
        ([{"row": 3}], "block"),
        ([1], "valid"),
        ([good] * 20_001, "too many changes"),
    ]:
        error = refused(post(owner, body(file, *fixes)), 422, "invalid_input")
        assert words in error["message"], fixes[:2]
        refused(send(owner, file, MANGA, fixes=fixes), 422, "invalid_input")
    for content in (
        file,
        b"",
        b"\n" + file,
        b"[]\n" + file,
        b"{}\n" + file,
        b'{"fixes": 1}\n' + file,
        b'{"fixes": [], "more": 1}\n' + file,
        b"[" * 100_000 + b"\n" + file,
    ):
        error = refused(post(owner, content), 422, "invalid_input")
        assert "Reload the page" in error["message"]
    assert counts(admin) == (0, 0, 0)


def test_many_fixes(owner):
    """More fields than any other request may have."""
    file = workbook({"A": {"Manga": [(f"Oak {i}", "Ann") for i in range(600)]}})
    fixes = [{"block": 0, "row": i + 3, "title": f"Elm {i}"} for i in range(600)]
    assert preview(owner, file, *fixes)["blocks"][0]["new"] == 600
    # Also when what follows is a text and no file.
    content = json.dumps({"fixes": fixes}).encode() + b"\ntitle,author"
    assert "not an Excel file" in refused(post(owner, content), 422, "invalid_input")["message"]


def test_speed(owner):
    """Ten thousand rows, among them what takes longest: one title and one book in many rows."""
    rows = [
        (f"Title {i % 4000}: a part", f"Author {i % 900}", f"House {i % 40}") for i in range(5000)
    ]
    same = [("Poems", f"Writer {chr(97 + i % 26) * 20} {i}") for i in range(3000)]
    file = workbook({"A": {"Manga": rows, "Graphics": same + [("Oak", "Ann")] * 2000}})
    started = time.process_time()  # Other programs on the same computer do not count.
    reply = preview(owner, file)
    assert time.process_time() - started < 10
    assert sum(block["rows"] for block in reply["blocks"]) == 10_000
    assert ("repeated", 2000) in [(i["kind"], len(i["rows"])) for i in reply["issues"]]
