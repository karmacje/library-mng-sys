"""The list of imports, and the removal of one."""

import time
from uuid import uuid4

from app.routers import imports
from tests import pg
from tests.test_import import MANGA, body, books, imported, send, workbook
from tests.test_photos import path, photos
from tests.test_save import counts, refused, results, row, save

FILE = workbook(
    {
        "A": {
            "Manga": [
                ("Ash", "Ann", "", 2),
                ("Elm", "Ann", "", 3),
                ("Fir", "Ann", "", 4),
                ("Oak", "Ann", "", 5),
                ("Yew", "Ann", "", 6),
            ]
        }
    }
)


def listed(client):
    reply = client.get("/api/import")
    assert reply.status_code == 200, reply.text
    return reply.json()["items"]


def remove(client, id):
    return client.delete(f"/api/import/{id}")


def scan(title, **changes):
    return row(title, author="Ann", duplicate_action="add_copy", **changes)


def titles(admin):
    return [(title, copies) for title, _, _, copies, _ in books(admin)]


def test_remove(owner, admin):
    save(owner, row("Before", author="Ann"), row("Yew", author="Ann"))
    first, second = str(uuid4()), str(uuid4())
    imported(send(owner, FILE, MANGA, import_id=first))
    imported(
        send(
            owner, workbook({"A": {"Manga": [("Other",), ("Oak", "Ann")]}}), MANGA, import_id=second
        )
    )
    ids = {title: str(id) for title, id in admin.execute("select title, id from books")}

    # Elm gets two copies with photos in one save. Fir is corrected first: 4 to 2, then one more.
    photo, other = scan("Elm", photo=True), scan("Elm", photo=True, copies=2)
    save(owner, photo, other)
    owner.patch(f"/api/books/{ids['Fir']}", json={"copies": 2, "publisher": "Hill"})
    save(owner, scan("Fir", publisher="Hill"))
    owner.patch(f"/api/books/{ids['Oak']}", json={"title": "Oaks", "copies": 7})
    owner.delete(f"/api/books/{ids['Ash']}")

    found = listed(owner)
    assert [item["id"] for item in found] == [second, first]
    assert found[1] | {"created_at": ""} == {
        "id": first,
        "created_at": "",
        "books": 3,
        "copies": 6 + 3 + 7,
        "edited": 1,  # Oak. Fir was edited too, but it was scanned and stays.
        "scanned": 2,
        "later": True,
    }
    assert found[0]["later"] is False

    before = admin.execute("select * from books where title = 'Oaks'").fetchall()
    reply = imported(remove(owner, first))
    assert reply == {"books": 1, "copies": 7, "kept": 2}
    left = [("Before", 1), ("Elm", 6), ("Fir", 3), ("Other", 1), ("Yew", 1)]
    assert titles(admin) == left
    assert photos(owner)["Elm"] == [path(photo), path(other)]
    assert [item["id"] for item in listed(owner)] == [second]

    # The same again, after the answer was lost.
    history = counts(admin)
    assert imported(remove(owner, first)) == reply
    assert (titles(admin), counts(admin)) == (left, history)
    # An old request for this import must not look as if it had worked.
    error = refused(send(owner, FILE, MANGA, import_id=first), 422, "invalid_input")
    assert "was removed" in error["message"]

    # By hand, as the migration says.
    admin.execute(
        "insert into books select b.* from history h, jsonb_populate_recordset("
        "null::books, h.before_record) b where h.action = 'import_removed'"
    )
    assert admin.execute("select * from books where title = 'Oaks'").fetchall() == before


def test_import_again(owner, admin):
    first = str(uuid4())
    done = imported(send(owner, FILE, MANGA, import_id=first))
    saved = books(admin)
    assert imported(remove(owner, first)) == {"books": 5, "copies": 20, "kept": 0}
    assert (books(admin), listed(owner)) == ([], [])
    assert imported(send(owner, FILE, MANGA)) == done
    assert books(admin) == saved
    assert len(listed(owner)) == 1
    # Without any of its books there is nothing to remove.
    for id in admin.execute("select id from books").fetchall():
        owner.delete(f"/api/books/{id[0]}")
    assert listed(owner) == []


def test_no_copies_are_lost(owner, admin):
    """Import, scan, remove, and import the same file again."""
    first = str(uuid4())
    imported(send(owner, FILE, MANGA, import_id=first))
    save(owner, scan("Elm", copies=2), scan("Fir"))
    before = books(admin)
    assert titles(admin) == [("Ash", 2), ("Elm", 5), ("Fir", 5), ("Oak", 5), ("Yew", 6)]
    assert imported(remove(owner, first)) == {"books": 3, "copies": 13, "kept": 2}
    assert titles(admin) == [("Elm", 5), ("Fir", 5)]
    assert imported(send(owner, FILE, MANGA)) == {"books": 3, "copies": 13, "in_catalog": 2}
    assert books(admin) == before


def test_later(owner):
    """Another import that added nothing counts too: its books belong to the first one."""
    first, second = str(uuid4()), str(uuid4())
    imported(send(owner, FILE, MANGA, import_id=first))
    assert [item["later"] for item in listed(owner)] == [False]
    assert imported(send(owner, FILE, MANGA, import_id=second))["books"] == 0
    assert [(item["id"], item["later"]) for item in listed(owner)] == [(first, True)]
    assert imported(remove(owner, second)) == {"books": 0, "copies": 0, "kept": 0}
    assert [(item["id"], item["later"]) for item in listed(owner)] == [(first, False)]


def test_refused(owner, demo, stranger, admin):
    first = str(uuid4())
    imported(send(owner, FILE, MANGA, import_id=first))
    for client, status in ((demo, 401), (stranger, 403)):
        refused(client.get("/api/import"), status, "unauthenticated")
        refused(remove(client, first), status, "unauthenticated")
    refused(remove(owner, uuid4()), 404, "not_found")
    refused(remove(owner, "1"), 422, "invalid_input")
    # Another row of the history is no import.
    assert results(save(owner, row())) == ["created"]
    scanned = admin.execute("select id from history where action = 'created'").fetchone()[0]
    refused(remove(owner, scanned), 404, "not_found")
    assert counts(admin) == (6, 1, 2)


def test_speed(owner, owner_db, admin):
    """Ten thousand Books, of which two thousand were scanned since."""
    rows = [(f"Title {i}", f"Author {i % 900}", "", 2) for i in range(10_000)]
    blocks, _ = imports.load(body(workbook({"A": {"Manga": rows}})))
    items = [book | {"subgenre_id": MANGA} for book in imports._books(blocks[0])]
    first = str(uuid4())
    owner_db.rpc("import_books", {"p_import": first, "p_items": items})
    admin.execute(
        "insert into receipts (library_id, receipt, actor, book_id)"
        " select library_id, gen_random_uuid(), %s, id from books"
        " where title like '%%7' or title like '%%8'",
        (pg.OWNER,),
    )
    started = time.monotonic()
    [item] = listed(owner)
    assert (item["books"], item["scanned"], time.monotonic() - started < 2) == (10_000, 2000, True)
    started = time.monotonic()
    reply = imported(remove(owner, first))
    assert time.monotonic() - started < 5
    assert reply == {"books": 8000, "copies": 16_000, "kept": 2000}
    assert admin.execute("select count(*), sum(copies) from books").fetchone() == (2000, 4000)
