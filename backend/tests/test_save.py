import time
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import psycopg
import pytest

from app.errors import AppError
from tests import pg

FANTASY = "00000000-0000-4000-8000-000000000021"
MANGA = "00000000-0000-4000-8000-000000000024"
FICTION = "00000000-0000-4000-8000-000000000020"


def row(title="Dune", **changes):
    return {
        "receipt": str(uuid4()),
        "title": title,
        "author": "Frank Herbert",
        "publisher": "",
        "subgenre_id": FANTASY,
        "copies": 1,
        "duplicate_action": None,
        **changes,
    }


def save(client, *items, **extra):
    body = {"request_id": str(uuid4()), "items": list(items), **extra}
    return client.post("/api/books/save", json=body)


def results(reply):
    assert reply.status_code == 200, reply.text
    return [item["result"] for item in reply.json()["items"]]


def refused(reply, status, code):
    assert (reply.status_code, reply.json()["error"]["code"]) == (status, code)
    return reply.json()["error"]


def books(admin):
    return admin.execute("select title, copies, subgenre_id::text from books order by title")


def counts(admin):
    return admin.execute(
        "select (select count(*) from books), (select count(*) from receipts),"
        " (select count(*) from history)"
    ).fetchone()


def test_created(owner, admin):
    request_id = str(uuid4())
    items = [row("  Dune "), row("Akira", subgenre_id=MANGA, copies=3)]
    reply = save(owner, *items, request_id=request_id)
    assert results(reply) == ["created", "created"]
    assert reply.json()["request_id"] == request_id
    assert [i["receipt"] for i in reply.json()["items"]] == [i["receipt"] for i in items]
    assert books(admin).fetchall() == [("Akira", 3, MANGA), ("Dune", 1, FANTASY)]
    found = admin.execute("select id::text, genre_id::text from books where title = 'Dune'")
    assert found.fetchone() == (reply.json()["items"][0]["book_id"], FICTION)
    history = admin.execute(
        "select actor::text, action, before_record, after_record ->> 'title' from history"
        " order by after_record ->> 'title'"
    ).fetchall()
    assert history == [
        (pg.OWNER, "created", None, "Akira"),
        (pg.OWNER, "created", None, "Dune"),
    ]


def test_retry(owner, admin):
    items = [row(copies=2), row(copies=3, duplicate_action="add_copy")]
    first = save(owner, *items)
    assert results(first) == ["created", "copies_added"]
    again = save(owner, *items)
    assert results(again) == ["already_saved"] * 2
    ids = [i["book_id"] for i in first.json()["items"]]
    assert [i["book_id"] for i in again.json()["items"]] == ids
    assert books(admin).fetchall() == [("Dune", 5, FANTASY)]
    assert counts(admin) == (1, 2, 2)

    admin.execute("delete from books")
    deleted = save(owner, *items)
    assert results(deleted) == ["already_saved"] * 2
    assert [i["book_id"] for i in deleted.json()["items"]] == [None, None]
    assert books(admin).fetchall() == []


def test_add_copy(owner, admin):
    save(owner, row(copies=2))
    more = row(
        " DUNE", author="frank  herbert", copies=3, subgenre_id=MANGA, duplicate_action="add_copy"
    )
    assert results(save(owner, more)) == ["copies_added"]
    assert books(admin).fetchall() == [("Dune", 5, FANTASY)]
    before, after = admin.execute(
        "select before_record, after_record from history where action = 'copies_added'"
    ).fetchone()
    assert (before["copies"], after["copies"]) == (2, 5)

    admin.execute("delete from books")
    assert results(save(owner, {**more, "receipt": str(uuid4())})) == ["created"]
    assert books(admin).fetchall() == [("DUNE", 3, MANGA)]

    admin.execute("update books set copies = 2147483647")
    refused(save(owner, {**more, "receipt": str(uuid4())}), 422, "invalid_input")


def test_undecided_duplicate(owner, admin):
    saved = row()
    save(owner, saved)
    in_catalog, new, in_batch = row("dune"), row("Akira"), row("AKIRA")
    error = refused(save(owner, saved, in_catalog, new, in_batch), 409, "duplicate")
    listed = [(i["receipt"], i["book"]["title"]) for i in error["items"]]
    assert listed == [(in_catalog["receipt"], "Dune"), (in_batch["receipt"], "Akira")]
    assert set(error["items"][0]["book"]) == {
        "id",
        "title",
        "author",
        "publisher",
        "copies",
        "genre_id",
        "genre",
        "subgenre_id",
        "subgenre",
        "photos",
    }
    assert books(admin).fetchall() == [("Dune", 1, FANTASY)]
    assert counts(admin) == (1, 1, 1)


def test_all_or_nothing(owner, admin):
    gone = row("Akira", subgenre_id=str(uuid4()))
    refused(save(owner, row(), gone), 404, "not_found")
    assert counts(admin) == (0, 0, 0)


@pytest.mark.parametrize(
    "changes",
    [
        {"title": ""},
        {"title": " \u3000\u0085\u2028\t"},
        {"title": "x" * 1001},
        {"title": "a\0b"},
        {"title": None},
        {"copies": 0},
        {"copies": 1_000_001},
        {"copies": "1"},
        {"copies": 1.0},
        {"copies": True},
        {"receipt": "x"},
        {"subgenre_id": "x"},
        {"subgenre_id": None},
        {"duplicate_action": "skip"},
        {"photo": "true"},
        {"photo": None},
        {"id": "extra"},
    ],
)
def test_validation_of_a_row(owner, admin, changes):
    refused(save(owner, row("Akira"), row(**changes)), 422, "invalid_input")
    assert counts(admin) == (0, 0, 0)


def test_validation(owner, admin):
    first = row()
    twice = row("Akira", receipt=first["receipt"].upper())
    refused(save(owner, first, twice), 422, "invalid_input")
    refused(save(owner), 422, "invalid_input")
    refused(save(owner, *[row(f"Book {n}") for n in range(31)]), 422, "batch_full")
    assert counts(admin) == (0, 0, 0)
    limits = [row(f"Book {n}", author="é" * 1000, copies=1_000_000) for n in range(30)]
    assert results(save(owner, *limits)) == ["created"] * 30


def test_owner_only(demo, stranger, admin):
    refused(save(demo, row()), 401, "unauthenticated")
    refused(save(stranger, row()), 403, "unauthenticated")
    assert counts(admin) == (0, 0, 0)


def test_function_checks_rows(owner_db, admin):
    """The owner can also call the function without this API."""
    bad = [{"copies": copies} for copies in (-1, 0, None, 1_000_001)]
    bad += [{"title": title} for title in ("", "\t\u3000", None)]
    for changes in bad:
        with pytest.raises(AppError, match="invalid_input"):
            owner_db.rpc("save_books", {"p_items": [row(**changes)]})
    assert counts(admin) == (0, 0, 0)


def test_concurrent(owner, admin):
    same = row(copies=2)
    with ThreadPoolExecutor(8) as pool:
        replies = list(pool.map(lambda _: results(save(owner, same))[0], range(8)))
    assert sorted(replies) == ["already_saved"] * 7 + ["created"]
    assert books(admin).fetchall() == [("Dune", 2, FANTASY)]

    with ThreadPoolExecutor(8) as pool:
        adds = [row(copies=3, duplicate_action="add_copy") for _ in range(8)]
        replies = list(pool.map(lambda item: results(save(owner, item))[0], adds))
    assert replies == ["copies_added"] * 8
    assert books(admin).fetchall() == [("Dune", 26, FANTASY)]


def test_save_vs_genre_delete(owner, admin, db_url):
    waiting = "select count(*) from pg_stat_activity where datname = current_database()"
    waiting += " and wait_event_type = 'Lock'"
    with psycopg.connect(db_url) as deletion, ThreadPoolExecutor(1) as pool:
        deletion.execute("select 1 from libraries for update")
        deletion.execute("delete from subgenres where id = %s", (MANGA,))
        reply = pool.submit(save, owner, row("Akira", subgenre_id=MANGA))
        deadline = time.monotonic() + 10
        while admin.execute(waiting).fetchone() == (0,):
            assert time.monotonic() < deadline, "the save did not wait"
            time.sleep(0.02)
        deletion.commit()
        refused(reply.result(), 404, "not_found")
    assert counts(admin) == (0, 0, 0)
