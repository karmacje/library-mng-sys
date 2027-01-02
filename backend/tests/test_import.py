import json
import logging
import re
import time
from datetime import date
from io import BytesIO
from uuid import uuid4
from zipfile import ZIP_DEFLATED, ZipFile

import pytest
from openpyxl import Workbook

from app.routers import imports
from tests import pg
from tests.test_save import counts, refused

SPECULATIVE = "00000000-0000-4000-8000-000000000021"
MANGA = "00000000-0000-4000-8000-000000000024"
EARLY = "00000000-0000-4000-8000-000000000031"
NAMES = ["BOOK ID", "BOOK TITLE", "AUTHOR", "PUBLISHER", "COPIES"]


def workbook(tabs):
    """Tabs of lists side by side: `{tab: {heading: [(title, author, publisher, copies), ...]}}`."""
    book = Workbook()
    book.remove(book.active)
    for tab, lists in tabs.items():
        sheet = book.create_sheet(tab)
        for i, (heading, rows) in enumerate(lists.items()):
            left = 1 + 6 * i
            sheet.cell(1, left, heading)
            sheet.merge_cells(start_row=1, end_row=1, start_column=left, end_column=left + 4)
            for j, name in enumerate(NAMES):
                sheet.cell(2, left + j, name)
            for number, row in enumerate(rows, start=1):
                sheet.cell(2 + number, left, number)
                for j, value in enumerate(row, start=1):
                    sheet.cell(2 + number, left + j, value)
    file = BytesIO()
    book.save(file)
    return file.getvalue()


def replaced(data, part, change):
    """The same file with one of its parts changed."""
    file = BytesIO()
    with ZipFile(BytesIO(data)) as old, ZipFile(file, "w", ZIP_DEFLATED) as new:
        for name in old.namelist():
            new.writestr(name, change(old.read(name)) if name == part else old.read(name))
    return file.getvalue()


def body(data, *fixes):
    return json.dumps({"fixes": fixes}).encode() + b"\n" + data


def post(client, content):
    """As the browser sends it."""
    headers = {"Content-Type": "application/octet-stream"}
    return client.post("/api/import/preview", content=content, headers=headers)


def preview(client, data, *fixes):
    reply = post(client, body(data, *fixes))
    assert reply.status_code == 200, reply.text
    return reply.json()


def send(client, data, *homes, import_id=None, fixes=()):
    params = {"import_id": import_id or str(uuid4()), "subgenre_id": homes}
    headers = {"Content-Type": "application/octet-stream"}
    return client.post("/api/import", params=params, content=body(data, *fixes), headers=headers)


def issues(reply, *kinds):
    """The rows and the words of these kinds: `[(kind, [Excel row], text)]`."""
    return [
        (issue["kind"], [row["row"] for row in issue["rows"]], issue.get("text"))
        for issue in reply["issues"]
        if issue["kind"] in kinds
    ]


def read(file):
    """The lists of the file with the books that can be imported."""
    blocks, _ = imports.load(body(file))
    return [(block["heading"], imports._books(block)) for block in blocks]


def imported(reply):
    assert reply.status_code == 200, reply.text
    return reply.json()


def books(admin):
    query = "select title, author, publisher, copies, subgenre_id::text from books order by 1, 3"
    return admin.execute(query).fetchall()


FILE = {
    "FICTION ": {
        "Speculative Fiction (Fantasy, Horror)": [
            (" First  Light ", "Ann Reed", None, None),
            ("Night Walk", "—", "-", 2),
            (None, "Nobody", None, None),
            (date(2026, 12, 6), "Ann Reed", None, None),
        ],
        "Manga": [(7, None, None, "3 pcs"), ("Odd", None, None, "V. 1"), ("Half", None, None, 1.5)],
        "Graphics": [],
    },
    "CHILDREN": {
        "Early Children's Books": [("FIRST light", "ann reed", None, 4), ("Ten Ducks", "", "", "")],
        "Something else": [("Lost", None, None, 1)],
    },
    "Notes": {},
}


def test_preview(owner, admin):
    file = workbook(FILE)
    reply = preview(owner, file)
    keys = "heading subgenre_id rows new in_catalog repeated problems skipped".split()
    assert [tuple(block[key] for key in keys) for block in reply["blocks"]] == [
        ("Speculative Fiction (Fantasy, Horror)", SPECULATIVE, 4, 2, 0, 0, 2, 0),
        ("Manga", MANGA, 3, 1, 0, 0, 2, 0),
        (
            "Early Children's Books",
            EARLY,
            2,
            1,
            0,
            1,
            0,
            0,
        ),  # The app writes it with another apostrophe.
        ("Something else", None, 1, 1, 0, 0, 0, 0),
    ]
    assert [block["tab"] for block in reply["blocks"]] == [
        "FICTION ",
        "FICTION ",
        "CHILDREN",
        "CHILDREN",
    ]
    assert reply["copies"] == 1 + 2 + 3 + 4 + 1 + 1
    assert issues(reply, "title", "text", "copies") == [
        ("title", [5], "The title is missing."),
        ("text", [6], "The title is the date December 6, 2026, and not a text."),
        (
            "copies",
            [4],
            "“V. 1” stands under Copies. It should be a whole number from 1 to 1,000,000.",
        ),
        (
            "copies",
            [5],
            "“1.5” stands under Copies. It should be a whole number from 1 to 1,000,000.",
        ),
    ]
    assert reply["tabs"] == []  # An empty one is no problem.
    assert reply["no_publisher"] == 6

    homes = [block["subgenre_id"] or MANGA for block in reply["blocks"]]
    assert imported(send(owner, file, *homes)) == {"books": 5, "copies": 12, "in_catalog": 0}
    assert books(admin) == [
        ("7", "", "", 3, MANGA),
        ("First Light", "Ann Reed", "", 5, SPECULATIVE),
        ("Lost", "", "", 1, MANGA),
        ("Night Walk", "", "", 2, SPECULATIVE),
        ("Ten Ducks", "", "", 1, EARLY),
    ]


def test_columns_and_texts(owner):
    """A tab without a heading row, with other columns between, and a tab that is no list."""
    book = Workbook()
    sheet = book.active
    sheet.title = "Manga"
    sheet.append(["Shelf", "Copies", "Book Title", "Year", "Author"])
    sheet.append(["A", 9, "Plain", 1999, "x" * 1001])
    sheet.append(["A", 9, "x" * 1000, 1999, None])
    sheet.append(["A", None, None, 1999, None])
    book.create_sheet("Notes").append(["Call Ann"])
    file = BytesIO()
    book.save(file)
    reply = preview(owner, file.getvalue())
    # The copies left of the title belong to no list.
    assert (reply["blocks"][0]["subgenre_id"], reply["blocks"][0]["new"], reply["copies"]) == (
        MANGA,
        1,
        1,
    )
    assert [tab["tab"] for tab in reply["tabs"]] == ["Notes"]
    [issue] = issues(reply, "title", "text", "copies")
    assert issue == ("text", [2], "The author holds at most 1,000 characters.")


def test_preview_writes_nothing(owner, admin):
    preview(owner, workbook(FILE))
    assert counts(admin) == (0, 0, 0)


def test_twice(owner, admin):
    file = workbook({"A": {"Manga": [("Dune", "", "", 2), ("Akira", "", "", 1)]}})
    first = str(uuid4())
    done = {"books": 2, "copies": 3, "in_catalog": 0}
    assert imported(send(owner, file, MANGA, import_id=first)) == done
    saved = books(admin)
    action, before, after = admin.execute(
        "select action, before_record, after_record from history where id = %s", (first,)
    ).fetchone()
    ids = {str(row[0]) for row in admin.execute("select id from books")}
    assert (action, before, set(after["book_ids"])) == ("imported", None, ids)

    # The same press, sent again after its answer was lost.
    assert imported(send(owner, file, MANGA, import_id=first)) == done
    assert counts(admin) == (2, 0, 1)
    # The same file, chosen again. Also for another sub-genre.
    assert preview(owner, file)["blocks"][0]["in_catalog"] == 2
    again = imported(send(owner, file, SPECULATIVE))
    assert again == {"books": 0, "copies": 0, "in_catalog": 2}
    assert books(admin) == saved


def test_same_book(owner, admin):
    """The first place in the file wins: tab by tab, and in a tab list by list."""
    file = workbook(
        {
            "A": {
                "Manga": [
                    ("Other", "", "", 1),
                    ("Ducks:  Ten", "Ann", "", 2),
                    ("DUCKS: TEN", "ann", "", None),
                ],
                "Graphics": [("Ducks: Ten", "Ann", "", 3)],
            },
            "B": {"Manga": [("ducks: ten", "Ann", "—", 4), ("Ducks: Ten", "Ann", "Reed", 1)]},
        }
    )
    reply = preview(owner, file)
    assert [(b["new"], b["repeated"]) for b in reply["blocks"]] == [(2, 1), (0, 1), (1, 1)]
    assert imported(send(owner, file, MANGA, SPECULATIVE, EARLY))["copies"] == reply["copies"] == 12
    assert books(admin)[:2] == [
        ("Ducks: Ten", "Ann", "", 10, MANGA),
        ("Ducks: Ten", "Ann", "Reed", 1, EARLY),
    ]


def sheet_file(*rows, tab="Shelf"):
    book = Workbook()
    book.active.title = tab
    for row in rows:
        book.active.append(row)
    file = BytesIO()
    book.save(file)
    return file.getvalue()


def test_title_headers(owner):
    """Each way to write the title column starts a list of its own."""
    for name in (
        "TITLE",
        "BOOK TITLES",
        "BOOK TITLE:",
        "BOOKTITLE",
        "Title of Book",
        "TITLE (ENGLISH)",
    ):
        file = sheet_file(
            ["Manga", None, None, "Graphics", None, None],
            ["BOOK TITLE", "AUTHOR", None, name, "AUTHOR", "COPIES"],
            ["One", "Ann", None, "Two", "Ben", 3],
        )
        assert read(file) == [
            ("Manga", [{"title": "One", "author": "Ann", "publisher": "", "copies": 1}]),
            ("Graphics", [{"title": "Two", "author": "Ben", "publisher": "", "copies": 3}]),
        ], name
    # A subtitle belongs to the book beside it.
    [(_, books)] = read(sheet_file(["BOOK TITLE", "SUBTITLE", "AUTHOR"], ["One", "Two", "Ann"]))
    assert books[0]["author"] == "Ann"


def test_lists_below_each_other(owner):
    head = ["BOOK TITLE", "AUTHOR"]
    below = [["Manga"], head, ["One", "Ann"], ["Graphics"]]
    for second in (head, ["Book titles:"], ["TITLE", "AUTHOR"]):
        file = sheet_file(*below, second, ["Two", "Ben"])
        error = refused(post(owner, body(file)), 422, "invalid_input")
        assert error["message"] == (
            "Another list starts in row 5 of the tab Shelf. "
            "Put it beside the first one or in its own tab."
        )
    lower = sheet_file(
        [*head, None, None], ["One", "Ann", None, "BOOK TITLE"], [None, None, None, "Two"]
    )
    error = refused(post(owner, body(lower)), 422, "invalid_input")
    assert "row 2 of the tab Shelf" in error["message"]
    # Books can have such names.
    [(_, books)] = read(sheet_file(head, ["Title", "Ann"], ["The Book Title", "Ben"]))
    assert [book["title"] for book in books] == ["Title", "The Book Title"]


def test_empty_rows_are_not_read(monkeypatch):
    """Thousands of empty rows below the books cost no time. A gap between books is no end."""
    rows = [("Oak", "Ann"), *[()] * 30, ("Elm", "Ben", None, 2)]
    file = workbook({"A": {"Manga": rows, "Graphics": rows[:1]}})
    sheet = "xl/worksheets/sheet1.xml"
    tail = b"".join(b'<row r="%d"><c r="B%d" s="0"/></row>' % (n, n) for n in range(35, 3000))
    filled = replaced(file, sheet, lambda xml: xml.replace(b"</sheetData>", tail + b"</sheetData>"))

    def rows_of(data):
        return [[row["row"] for row in block["rows"]] for block in imports.load(body(data))[0]]

    expected = read(file)
    assert [book["title"] for book in expected[0][1]] == ["Oak", "Elm"]
    assert rows_of(file) == [[3, 34], [3]]
    # Where the last row is not certain, all of them are read.
    for change in (
        lambda xml: re.sub(rb"<(/?)(?=\w)", rb"<\1x:", xml).replace(b"xmlns=", b"xmlns:x="),
        lambda xml: re.sub(rb'<row r="(\d+)"', rb"<row r='\1'", xml),
        lambda xml: xml.replace(b'<row r="2"', b"<row"),
        lambda xml: xml.replace(b"<v>", b"<v\n>"),
        lambda xml: (
            b'<?xml version="1.0" encoding="UTF-16"?>'.decode().encode("utf-16")
            + re.sub(rb"<\?.*?\?>", b"", xml).decode().encode("utf-16-le")
        ),
    ):
        data = replaced(filled, sheet, change)
        assert (read(data), rows_of(data)) == (expected, [[3, 34], [3]])
    monkeypatch.setattr(imports, "MAX_ROWS", 34)
    assert (read(filled), rows_of(filled)) == (expected, [[3, 34], [3]])


def test_error_values(owner):
    errors = ["#N/A", "#REF!", "#VALUE!", "#DIV/0!", "#NAME?", "#NULL!", "#NUM!"]
    rows = [[*(["x"] * i), error, *([None] * (3 - i))] for error in errors for i in range(4)]
    file = sheet_file(["BOOK TITLE", "AUTHOR", "PUBLISHER", "COPIES"], ["Good"], *rows)
    reply = preview(owner, file)
    assert (reply["blocks"][0]["new"], reply["blocks"][0]["problems"]) == (1, 28)
    texts = [text for _, _, text in issues(reply, "text", "copies")]
    assert texts[:3] == [
        f"The {name} is the Excel error #N/A." for name in ("title", "author", "publisher")
    ]
    assert (
        texts[21] == "“#N/A” stands under Copies. It should be a whole number from 1 to 1,000,000."
    )


def test_all_or_nothing(owner, owner_db, admin):
    def item(**changes):
        good = {"title": "Dune", "author": "", "publisher": "", "subgenre_id": MANGA, "copies": 1}
        return good | changes

    for bad, code in [
        ({"title": "\u00a0"}, "invalid_input"),
        ({"title": "x" * 1001}, "invalid_input"),
        ({"copies": 0}, "invalid_input"),
        ({"copies": 1_000_001}, "invalid_input"),
        ({"copies": None}, "invalid_input"),
        ({"title": "good", "copies": 1_000_000}, "invalid_input"),  # Together one too many.
        ({"subgenre_id": str(uuid4())}, "not_found"),
        ({"subgenre_id": None}, "not_found"),
    ]:
        items = [item(title="Good"), item(**{"title": "Bad", **bad})]
        with pytest.raises(imports.AppError) as raised:
            owner_db.rpc("import_books", {"p_import": str(uuid4()), "p_items": items})
        assert raised.value.code == code, bad
    file = workbook({"A": {"Manga": [("Dune",)]}})
    refused(send(owner, file, str(uuid4())), 404, "not_found")
    refused(send(owner, file), 422, "invalid_input")
    refused(send(owner, file, MANGA, MANGA), 422, "invalid_input")
    refused(send(owner, file, MANGA, import_id="1"), 422, "invalid_input")
    assert counts(admin) == (0, 0, 0)


def test_ten_thousand(owner, admin):
    rows = [
        (f"Title {i}: a part of it", f"Author {i % 900}", f"House {i % 40}", i % 3 or None)
        for i in range(5000)
    ]
    file = workbook(
        {"A": {"Manga": rows, "Graphics": [(f"More {t}", a, p, c) for t, a, p, c in rows]}}
    )
    assert sum(block["new"] for block in preview(owner, file)["blocks"]) == 10_000

    items = [book | {"subgenre_id": MANGA} for _, books in read(file) for book in books]
    started = time.monotonic()
    done = pg.PgDb(_url(admin), pg.OWNER_TOKEN).rpc(
        "import_books", {"p_import": str(uuid4()), "p_items": items}
    )
    assert time.monotonic() - started < 5
    assert done["books"] == 10_000

    for path in (
        "/api/books",
        "/api/books?q=more%20title%204999",
        "/api/books?page=300",
        "/api/books/export",
    ):
        times = []
        for _ in range(3):  # The best of three: other programs run on the same computer.
            started = time.monotonic()
            reply = owner.get(path)
            times.append(time.monotonic() - started)
        assert (reply.status_code, min(times) < 1) == (200, True), (path, times)
    assert len(reply.text.splitlines()) == 10_001
    assert owner.get("/api/books?q=more%20title%204999").json()["total"] == 1
    assert sum(block["in_catalog"] for block in preview(owner, file)["blocks"]) == 10_000


def _url(admin):
    return (
        f"{admin.info.dsn} password={admin.info.password}"
        if admin.info.password
        else admin.info.dsn
    )


def test_bad_files(owner, monkeypatch, caplog):
    good = workbook({"A": {"Manga": [("Dune",)]}})
    sheet = "xl/worksheets/sheet1.xml"
    entity = b'<!DOCTYPE a [<!ENTITY a "' + b"x" * 1000 + b'">]>'
    files = {
        b"": "not an Excel file",
        b"title,author\nDune,": "not an Excel file",
        b"PK\x03\x04 cut off": "not an Excel file",
        b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + bytes(600): "password",
        good[: len(good) // 2]: "not an Excel file",
        replaced(good, sheet, lambda xml: xml[:-40]): "damaged",
        replaced(good, sheet, lambda xml: entity + xml.replace(b"Dune", b"&a;" * 9)): "damaged",
        replaced(good, sheet, lambda xml: xml + b" " * imports.MAX_UNPACKED): "too large",
        workbook({"A": {}}): "No books were found",
        workbook({"A": {"Manga": []}}): "No books were found",
    }
    for file, words in files.items():
        error = refused(post(owner, body(file)), 422, "invalid_input")
        assert words in error["message"]
        refused(send(owner, file, MANGA), 422, "invalid_input")
    refused(post(owner, bytes(4 * 1024 * 1024 + 1)), 413, "too_large")

    three = workbook({"A": {"Manga": [("Secret title",)] * 3}})
    monkeypatch.setattr(imports, "MAX_BOOKS", 2)
    error = refused(post(owner, body(three)), 422, "invalid_input")
    assert "too many books" in error["message"]
    monkeypatch.setattr(imports, "MAX_ROWS", 4)
    error = refused(post(owner, body(three)), 422, "invalid_input")
    assert "too many rows" in error["message"]
    with caplog.at_level(logging.DEBUG):
        post(owner, body(good))
        send(owner, good, MANGA)
    assert "route=/api/import/preview" in caplog.text
    assert "Dune" not in caplog.text


def test_owner_only(demo, stranger, admin):
    file = workbook({"A": {"Manga": [("Dune",)]}})
    for client, status in ((demo, 401), (stranger, 403)):
        refused(post(client, body(file)), status, "unauthenticated")
        refused(send(client, file, MANGA), status, "unauthenticated")
    assert counts(admin) == (0, 0, 0)
