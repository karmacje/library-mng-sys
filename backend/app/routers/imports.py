"""Imports the books of an Excel file (IM-4)."""

import logging
import re
from datetime import date, time, timedelta
from io import BytesIO
from typing import IO, Annotated, Any
from uuid import UUID
from xml.parsers.expat import ExpatError, ParserCreate
from zipfile import BadZipFile, ZipFile

from fastapi import APIRouter, Depends, Query, Request
from openpyxl import load_workbook
from openpyxl.cell.cell import ERROR_CODES

from app.auth import require_owner
from app.db import Db, get_db
from app.errors import AppError
from app.routers.classify import book_match
from app.schemas import clean_text

log = logging.getLogger("app")
router = APIRouter(prefix="/api/import", dependencies=[Depends(require_owner)])

MAX_UNPACKED = 50 * 1024 * 1024
MAX_ROWS = 100_000  # Empty ones count: each costs time to read.
MAX_COLUMNS = 200
MAX_BOOKS = 20_000
MAX_COPIES = 1_000_000
MAX_LISTED = 200  # Problems in one reply. The numbers count them all.
TEXTS = ("title", "author", "publisher")
HEADERS = ("author", "publisher", "copies")
# These cannot be the title of a real book. "Title" alone can.
TITLE_HEADERS = {"book title", "book titles", "booktitle", "booktitles", "title of book"}
_TITLE = re.compile(r"(?<!sub)(?<!sub[ -])title")
_COPIES = re.compile(r"(\d{1,9})\s*(copy|copies|pcs?\.?)?", re.IGNORECASE)
_DASHES = re.compile(r"[-\u2013\u2014]+")


class Problem(Exception):
    """Why a row cannot be imported, in words for the owner."""


def _refuse(message: str) -> AppError:
    return AppError("invalid_input", message)


async def _body(request: Request) -> bytes:
    """The file itself. `RequestMiddleware` has already refused more than 4 MB."""
    return await request.body()


def _text(value: Any) -> str:
    """One line without extra spaces. A dash alone means that there is nothing."""
    if value is None:
        return ""
    if value in ERROR_CODES:
        raise Problem(f"The title, author or publisher is the Excel error {value}.")
    if isinstance(value, date | time | timedelta):
        raise Problem("The title, author or publisher is a date. Write it as text.")
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    try:
        text = clean_text(" ".join(str(value).split()))
    except ValueError as error:
        raise Problem(f"The title, author or publisher {error}.") from None
    return "" if _DASHES.fullmatch(text) else text


def _copies(value: Any) -> int:
    """A blank cell is one copy. "2 copies" and "2 pcs" are 2."""
    try:
        text = _text(value) or "1"
    except Problem:
        text = ""
    found = _COPIES.fullmatch(text)
    if not found or not 1 <= int(found[1]) <= MAX_COPIES:
        raise Problem("Copies is not a whole number from 1 to 1,000,000.")
    return int(found[1])


def _book(cells: dict[str, Any]) -> dict[str, Any]:
    book = {name: _text(cells.get(name)) for name in TEXTS}
    if not book_match(book["title"]):
        raise Problem("The title is missing.")
    return book | {"copies": _copies(cells.get("copies"))}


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
        blocks.append({"tab": tab, "heading": heading, "columns": columns, "rows": 0, "books": []})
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


def read_file(data: bytes) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """The lists of the file, in its order, and the rows that cannot be imported."""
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


def _read(data: bytes) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    with ZipFile(BytesIO(data)) as archive:
        # Reading never goes past the size stated here.
        if sum(part.file_size for part in archive.infolist()) > MAX_UNPACKED:
            raise _refuse("This file is too large. It may unpack to 50 MB at most.")
        for part in archive.namelist():
            with archive.open(part) as xml:
                _no_entities(xml)
    found, problems = [], []
    seen = 0
    for sheet in load_workbook(BytesIO(data), read_only=True, data_only=True).worksheets:
        sheet.reset_dimensions()  # The stated size can be too small.
        blocks: list[dict[str, Any]] = []
        above: tuple = ()
        used = False
        for number, row in enumerate(
            sheet.iter_rows(max_col=MAX_COLUMNS, values_only=True), start=1
        ):
            seen += 1
            if seen > MAX_ROWS:
                raise _refuse(
                    "This file has too many rows. 100,000 is the most, empty ones included."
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
                block["rows"] += 1
                try:
                    block["books"].append(_book(cells))
                except Problem as problem:
                    where = {"tab": sheet.title, "heading": block["heading"], "row": number}
                    problems.append(where | {"reason": str(problem)})
        if used and not blocks:
            reason = "This tab has no column BOOK TITLE, so it is left out."
            # First, so that it is always among those that are listed.
            problems.insert(0, {"tab": sheet.title, "heading": None, "row": None, "reason": reason})
        found += [block for block in blocks if block["rows"]]
    if not found:
        raise _refuse("No books were found. A list needs a column with the name BOOK TITLE.")
    if sum(len(block["books"]) for block in found) > MAX_BOOKS:
        raise _refuse("This file has too many books. 20,000 rows is the most.")
    return found, problems


def _home(heading: str, subgenres: dict[str, str | None]) -> str | None:
    """The sub-genre that the heading names, also when a list in brackets follows the name."""
    return subgenres.get(_name(heading)) or subgenres.get(_name(heading.partition("(")[0]))


def _name(text: str) -> str:
    return book_match(text.replace("\u2019", "'"))


@router.post("/preview")
def preview(
    data: Annotated[bytes, Depends(_body)], db: Annotated[Db, Depends(get_db)]
) -> dict[str, Any]:
    """What an import would do. Writes nothing."""
    blocks, problems = read_file(data)
    subgenres: dict[str, str | None] = {}
    for genre in db.rpc("get_taxonomy")["genres"]:
        for sub in genre["subgenres"]:
            name = _name(sub["name"])
            # A name that two genres use says nothing.
            subgenres[name] = None if name in subgenres else sub["id"]
    books = [book for block in blocks for book in block["books"]]
    matches = iter(enumerate(db.rpc("match_books", {"p_items": books}), start=1))
    lines = []
    copies = 0
    for block in blocks:
        line = {"new": 0, "in_catalog": 0, "repeated": 0}
        for book, (number, (first, known)) in zip(block["books"], matches, strict=False):
            line["repeated" if first < number else "in_catalog" if known else "new"] += 1
            copies += 0 if known else book["copies"]
        lines.append(
            {
                "tab": block["tab"],
                "heading": block["heading"],
                "subgenre_id": _home(block["heading"], subgenres),
                "rows": block["rows"],
                **line,
                "problems": block["rows"] - len(block["books"]),
            }
        )
    return {"blocks": lines, "copies": copies, "problems": problems[:MAX_LISTED]}


@router.post("")
def import_file(
    import_id: UUID,
    subgenre_id: Annotated[list[UUID], Query()],
    data: Annotated[bytes, Depends(_body)],
    db: Annotated[Db, Depends(get_db)],
) -> dict[str, Any]:
    """`subgenre_id` is given once per block, in the order of the preview."""
    blocks, _ = read_file(data)
    if len(subgenre_id) != len(blocks):
        raise _refuse("The file has changed since the preview. Choose it again.")
    items = [
        book | {"subgenre_id": str(home)}
        for block, home in zip(blocks, subgenre_id, strict=True)
        for book in block["books"]
    ]
    return db.rpc("import_books", {"p_import": str(import_id), "p_items": items})
