"""Imports the books of an Excel file, and removes an import again (IM-4 to IM-6)."""

import json
import logging
import re
from collections import Counter
from datetime import date, time, timedelta
from io import BytesIO
from typing import IO, Annotated, Any
from uuid import UUID
from xml.parsers.expat import ExpatError, ParserCreate
from zipfile import BadZipFile, ZipFile

from fastapi import APIRouter, Depends, Query, Request
from fastapi.exceptions import RequestValidationError
from openpyxl import load_workbook
from openpyxl.cell.cell import ERROR_CODES
from pydantic import Field, StrictBool, StrictInt, ValidationError

from app.auth import require_owner
from app.db import Db, get_db
from app.errors import AppError
from app.import_check import find_issues
from app.routers.classify import book_match
from app.schemas import Model, Text, clean_text

log = logging.getLogger("app")
router = APIRouter(prefix="/api/import", dependencies=[Depends(require_owner)])

MAX_UNPACKED = 50 * 1024 * 1024
MAX_ROWS = 100_000  # Empty ones above the last value count: each costs time to read.
MAX_COLUMNS = 200
MAX_BOOKS = 20_000
MAX_COPIES = 1_000_000
TEXTS = ("title", "author", "publisher")
HEADERS = ("author", "publisher", "copies")
# These cannot be the title of a real book. "Title" alone can.
TITLE_HEADERS = {"book title", "book titles", "booktitle", "booktitles", "title of book"}
_TITLE = re.compile(r"(?<!sub)(?<!sub[ -])title")
_COPIES = re.compile(r"(\d{1,9})\s*(copy|copies|pcs?\.?)?", re.IGNORECASE)
_VOLUME = re.compile(r"(v(?:ol(?:ume)?)?\.?)\s*(\d{1,4})", re.IGNORECASE)
_ROW_NUMBER = re.compile(rb'<row\s[^>]*?(?<=\s)r="(\d+)"')
# Names with a prefix, or a line break in the tag. Excel and Google Sheets write neither.
_OTHER_XML = re.compile(rb":(?:row|v|is)[\s>/]|<(?:v|is)[\t\r\n]")
_DASHES = re.compile(r"[-\u2013\u2014]+")


class Problem(Exception):
    """Why a row cannot be imported, in words for the owner, with a suggestion if there is one."""

    def __init__(self, text: str, fix: dict[str, Any] | None = None) -> None:
        super().__init__(text)
        self.fix = fix


class Fix(Model):
    """What the owner changed in one row. A field may be left out, but not null."""

    block: Annotated[StrictInt, Field(ge=0)]
    row: Annotated[StrictInt, Field(ge=1)]
    title: Text = None
    author: Text = None
    publisher: Text = None
    copies: Annotated[StrictInt, Field(ge=1, le=MAX_COPIES)] = None
    skip: StrictBool = False


def _refuse(message: str) -> AppError:
    return AppError("invalid_input", message)


async def _body(request: Request) -> bytes:
    """The fixes and the file. `RequestMiddleware` has already refused more than 4 MB."""
    return await request.body()


def _few(pairs: list[tuple]) -> dict:
    """Refuses absurdly many unknown fields: each one costs a whole error."""
    if len(pairs) > 20:
        raise ValueError
    return dict(pairs)


def _fixes(line: bytes) -> list[Fix]:
    try:
        sent = json.loads(line, object_pairs_hook=_few)
    except ValueError, RecursionError:
        sent = None
    if not isinstance(sent, dict) or set(sent) != {"fixes"} or not isinstance(sent["fixes"], list):
        raise _refuse("The request is not complete. Reload the page and choose the file again.")
    if len(sent["fixes"]) > MAX_BOOKS:
        raise _refuse("These are too many changes. 20,000 is the most.")
    try:
        # One by one, so that it stops at the first wrong one.
        return [Fix.model_validate(fix) for fix in sent["fixes"]]
    except ValidationError as error:
        raise RequestValidationError(error.errors()) from None


def _text(name: str, value: Any, years: Counter[int]) -> str:
    """One line without extra spaces. A dash alone means that there is nothing."""
    if value is None:
        return ""
    if value in ERROR_CODES:
        raise Problem(f"The {name} is the Excel error {value}.")
    if isinstance(value, date):
        day = f"{value:%B} {value.day}"
        # Excel adds the year in which it was typed. Another one may belong to the title.
        typed = value.year >= date.today().year - 1 or years[value.year] > 1
        fix = {"title": day if typed else f"{day}, {value.year}"} if name == "title" else None
        raise Problem(f"The {name} is the date {day}, {value.year}, and not a text.", fix)
    if isinstance(value, time | timedelta):
        raise Problem(f"The {name} is a time, and not a text.")
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    try:
        text = clean_text(" ".join(str(value).split()))
    except ValueError as error:
        raise Problem(f"The {name} {error}.") from None
    return "" if _DASHES.fullmatch(text) else text


def _readable(value: Any) -> str:
    """What the owner sees of a text that cannot be imported."""
    try:
        return "" if value in ERROR_CODES else clean_text(str(value)[:1000])
    except ValueError:
        return ""


def _copies(value: Any, title: str) -> int:
    """A blank cell is one copy. "2 copies" and "2 pcs" are 2."""
    try:
        text = _text("copies", value, Counter()) or "1"
    except Problem:
        text = ""
    found = _COPIES.fullmatch(text)
    if found and 1 <= int(found[1]) <= MAX_COPIES:
        return int(found[1])
    fix = None
    if volume := _VOLUME.fullmatch(text):
        name = f"{volume[1]} {volume[2]}"
        if not title.casefold().endswith(name.casefold()):
            title = f"{title} {name}"
        fix = {"title": title, "copies": 1} if len(title) <= 1000 else None
    shown = text or " ".join(str(value).split())
    raise Problem(
        f"\u201c{shown[:50]}\u201d stands under Copies. "
        "It should be a whole number from 1 to 1,000,000.",
        fix,
    )


def _book(cells: dict[str, Any], years: Counter[int]) -> dict[str, Any]:
    """A row as it would be imported. With a `problem` it cannot be imported."""
    book: dict[str, Any] = {"copies": None, "problem": None}
    wrong = []
    for name in TEXTS:
        try:
            book[name] = _text(name, cells.get(name), years)
        except Problem as problem:
            value = cells[name]
            book[name] = "" if isinstance(value, date | time | timedelta) else _readable(value)
            wrong.append((name, problem))
    kind = "text"
    if not book_match(book["title"]) and "title" not in dict(wrong):
        kind, wrong = "title", [("title", Problem("The title is missing."))]
    if not wrong:
        try:
            book["copies"] = _copies(cells.get("copies"), book["title"])
        except Problem as problem:
            kind, wrong = "copies", [("copies", problem)]
    if wrong:
        text = " ".join(str(problem) for _, problem in wrong)
        fix = wrong[0][1].fix if len(wrong) == 1 else None
        book["problem"] = {"kind": kind, "text": text, "fix": fix}
    return book


def _key(book: dict[str, Any]) -> tuple[str, ...]:
    return tuple(book_match(book[name]) for name in TEXTS)


def _title_header(row: tuple, used: set[int]) -> bool:
    """If the row starts a list. "Title" alone counts outside a list or beside another name."""
    for i, value in enumerate(row):
        if isinstance(value, str) and "title" in value.casefold():
            name = book_match(value)
            if name in TITLE_HEADERS:
                return True
            if name in ("title", "titles") and (
                i not in used or any(book_match(str(other or "")) in HEADERS for other in row)
            ):
                return True
    return False


def _blocks(tab: str, heads: tuple, names: tuple) -> list[dict[str, Any]]:
    """A tab can hold several lists side by side, each with its name above its title."""
    if not _title_header(names, set()):
        return []
    fields = [book_match(str(name or "")) for name in names]
    starts = [i for i, field in enumerate(fields) if _TITLE.search(field)]
    blocks = []
    for k, start in enumerate(starts):
        before = starts[k - 1] if k else -1
        end = starts[k + 1] if k + 1 < len(starts) else len(fields)
        columns = {"title": start}
        for i in range(start + 1, end):
            if fields[i] in HEADERS:
                columns.setdefault(fields[i], i)
        above = [str(h).strip() for h in heads[before + 1 : start + 1] if h is not None]
        heading = next((h for h in reversed(above) if h), tab)
        blocks.append({"tab": tab, "heading": heading, "columns": columns, "rows": []})
    return blocks


def _no_entities(xml: IO[bytes]) -> None:
    """Refuses a document type: its entities turn a small file into gigabytes. Excel has none."""
    seen: list[str] = []
    parser = ParserCreate()
    parser.StartDoctypeDeclHandler = lambda *_: seen.append("type")
    parser.StartElementHandler = lambda *_: seen.append("element")
    try:
        while not seen and (chunk := xml.read(65536)):
            parser.Parse(chunk)
    except ExpatError:
        pass  # No XML, or damaged: openpyxl uses the same parser and refuses it if it needs it.
    if seen and seen[0] == "type":
        raise _refuse("This Excel file is damaged or cannot be read.")


def read_file(data: bytes) -> tuple[list[dict[str, Any]], list[dict[str, str]]]:
    """The lists of the file with their rows as they are, and the tabs that are left out."""
    try:
        return _read(data)
    except AppError:
        raise
    except BadZipFile:
        if data.startswith(b"\xd0\xcf\x11\xe0"):  # Both are this older kind of file.
            raise _refuse(
                "This file is protected with a password, or it is an old .xls file. "
                "Save it as .xlsx without a password."
            ) from None
        raise _refuse("This is not an Excel file (.xlsx).") from None
    except Exception as error:
        # openpyxl raises many kinds for a damaged file. Their text can hold cells: do not log it.
        log.warning("import file refused type=%s", type(error).__name__)
        raise _refuse("This Excel file is damaged or cannot be read.") from None


def _last_row(sheet: Any) -> int | None:
    """The last row with a value: below it there can be thousands of empty ones. None if unsure."""
    with sheet._get_source() as source:
        xml = source.read()
    end = max(xml.rfind(tag) for tag in (b"<v>", b"<v ", b"<is>", b"<is "))
    numbers = _ROW_NUMBER.findall(xml, 0, max(end, 0))
    # A row without a number would make the others wrong.
    if not numbers or len(numbers) != xml.count(b"<row", 0, end) or _OTHER_XML.search(xml):
        return None
    return max(map(int, numbers))


def _read(data: bytes) -> tuple[list[dict[str, Any]], list[dict[str, str]]]:
    with ZipFile(BytesIO(data)) as archive:
        # Reading never goes past the size stated here.
        if sum(part.file_size for part in archive.infolist()) > MAX_UNPACKED:
            raise _refuse("This file is too large. It may unpack to 50 MB at most.")
        for part in archive.namelist():
            with archive.open(part) as xml:
                _no_entities(xml)
    found, tabs = [], []
    seen = books = 0
    for sheet in load_workbook(BytesIO(data), read_only=True, data_only=True).worksheets:
        sheet.reset_dimensions()  # The stated size can be too small.
        blocks: list[dict[str, Any]] = []
        above: tuple = ()
        used = False
        for number, row in enumerate(
            sheet.iter_rows(max_row=_last_row(sheet), max_col=MAX_COLUMNS, values_only=True),
            start=1,
        ):
            seen += 1
            if seen > MAX_ROWS:
                raise _refuse(
                    "This file has too many rows. 100,000 is the most, with the empty ones between."
                )
            if not blocks:
                used = used or any(value is not None for value in row)
                blocks = _blocks(sheet.title, above, row)
                above = row
                lists = {i for block in blocks for i in block["columns"].values()}
                continue
            if _title_header(row, lists):
                raise _refuse(
                    f"Another list starts in row {number} of the tab {sheet.title}. "
                    "Put it beside the first one or in its own tab."
                )
            for block in blocks:
                cells = {name: row[i] for name, i in block["columns"].items()}
                if all(value is None or not str(value).strip() for value in cells.values()):
                    continue
                books += 1
                if books > MAX_BOOKS:
                    raise _refuse("This file has too many books. 20,000 rows is the most.")
                block["rows"].append({"row": number, "cells": cells})
        if used and not blocks:
            reason = "This tab has no column BOOK TITLE, so it is left out."
            tabs.append({"tab": sheet.title, "reason": reason})
        found += [block for block in blocks if block["rows"]]
    if not found:
        raise _refuse("No books were found. A list needs a column with the name BOOK TITLE.")
    return found, tabs


def load(
    body: Annotated[bytes, Depends(_body)],
) -> tuple[list[dict[str, Any]], list[dict[str, str]]]:
    """The fixes, a line break, and the file. The preview and the import both use this, so the
    import writes what the preview counted."""
    line, _, data = body.partition(b"\n")
    fixes = _fixes(line)
    blocks, tabs = read_file(data)
    years = Counter(
        value.year
        for block in blocks
        for row in block["rows"]
        for value in row["cells"].values()
        if isinstance(value, date)
    )
    fix_of = {(fix.block, fix.row): fix.model_dump(exclude_unset=True) for fix in fixes}
    if len(fix_of) < len(fixes):
        raise _refuse("Two changes are for the same row. Reload the page.")
    for i, block in enumerate(blocks):
        for row in block["rows"]:
            fix = fix_of.pop((i, row["row"]), {})
            cells = row.pop("cells")
            row |= _book(cells | fix, years) | {"block": i, "skip": fix.get("skip", False)}
            row["key"] = _key(row)
            old = _book(cells, years) if fix else row
            # For the checks: the row as the file has it, or None if it cannot be imported.
            row["was"] = None if old["problem"] else _key(old)
            row["author_fixed"] = "author" in fix
            row["changed"] = fix and _changed(old, fix)
    if fix_of:
        block, number = next(iter(fix_of))
        raise _refuse(
            f"Row {number} of list {block + 1} is changed, but it is not in this file. "
            "Choose the file again."
        )
    return blocks, tabs


def _changed(old: dict[str, Any], fix: dict[str, Any]) -> dict[str, Any]:
    """A row as the file has it, with what the owner did to it."""
    line = {name: fix[name] for name in ("block", "row")}
    line |= {name: old[name] for name in (*TEXTS, "copies")}
    line["fix"] = {name: value for name, value in fix.items() if name not in ("block", "row")}
    return line | ({"text": old["problem"]["text"]} if old["problem"] else {})


def _books(block: dict[str, Any]) -> list[dict[str, Any]]:
    """The rows that are imported."""
    return [
        {name: row[name] for name in (*TEXTS, "copies")}
        for row in block["rows"]
        if not row["skip"] and not row["problem"]
    ]


def _home(heading: str, subgenres: dict[str, str | None]) -> str | None:
    """The sub-genre that the heading names, also when a list in brackets follows the name."""
    return subgenres.get(_name(heading)) or subgenres.get(_name(heading.partition("(")[0]))


def _name(text: str) -> str:
    return book_match(text.replace("\u2019", "'"))


File = Annotated[tuple[list[dict[str, Any]], list[dict[str, str]]], Depends(load)]
Database = Annotated[Db, Depends(get_db)]


@router.post("/preview")
def preview(file: File, db: Database) -> dict[str, Any]:
    """What an import would do, and what may be wrong in the file. Writes nothing."""
    blocks, tabs = file
    subgenres: dict[str, str | None] = {}
    for genre in db.rpc("get_taxonomy")["genres"]:
        for sub in genre["subgenres"]:
            name = _name(sub["name"])
            # A name that two genres use says nothing.
            subgenres[name] = None if name in subgenres else sub["id"]
    lists = [_books(block) for block in blocks]
    books = [book for books in lists for book in books]
    matches = iter(enumerate(db.rpc("match_books", {"p_items": books}), start=1))
    lines = []
    copies = 0
    for block, books_here in zip(blocks, lists, strict=True):
        line = {"new": 0, "in_catalog": 0, "repeated": 0}
        for book, (number, (first, known)) in zip(books_here, matches, strict=False):
            line["repeated" if first < number else "in_catalog" if known else "new"] += 1
            copies += 0 if known else book["copies"]
        skipped = sum(row["skip"] for row in block["rows"])
        lines.append(
            {
                "tab": block["tab"],
                "heading": block["heading"],
                "subgenre_id": _home(block["heading"], subgenres),
                "rows": len(block["rows"]),
                **line,
                "problems": len(block["rows"]) - len(books_here) - skipped,
                "skipped": skipped,
            }
        )
    return {
        "blocks": lines,
        "copies": copies,
        "tabs": tabs,
        "issues": find_issues(blocks),
        "changed": [row["changed"] for block in blocks for row in block["rows"] if row["changed"]],
        "no_publisher": sum(not book["publisher"] for book in books),
    }


@router.post("")
def import_file(
    import_id: UUID,
    subgenre_id: Annotated[list[UUID], Query()],
    file: File,
    db: Database,
) -> dict[str, Any]:
    """`subgenre_id` is given once per block, in the order of the preview."""
    blocks, _ = file
    if len(subgenre_id) != len(blocks):
        raise _refuse("The file has changed since the preview. Choose it again.")
    copies = Counter()
    for block in blocks:
        for row in block["rows"]:
            if not row["skip"] and not row["problem"]:
                copies[row["key"]] += row["copies"]
                if copies[row["key"]] > MAX_COPIES:
                    raise _refuse(
                        f"The copies of \u201c{row['title'][:100]}\u201d add up to more than "
                        "1,000,000. Correct them first."
                    )
    items = [
        book | {"subgenre_id": str(home)}
        for block, home in zip(blocks, subgenre_id, strict=True)
        for book in _books(block)
    ]
    return db.rpc("import_books", {"p_import": str(import_id), "p_items": items})


@router.get("")
def list_imports(db: Database) -> dict[str, Any]:
    return db.rpc("list_imports")


@router.delete("/{id}")
def remove_import(id: UUID, db: Database) -> dict[str, Any]:
    return db.rpc("remove_import", {"p_import": str(id)})
