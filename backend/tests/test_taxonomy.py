from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import pytest

from tests import pg

ID = "00000000-0000-4000-8000-0000000000"
NON_FICTION, FICTION, CHILDREN = ID + "10", ID + "20", ID + "30"
BIOGRAPHY, SPECULATIVE, LITERARY, MANGA = ID + "11", ID + "21", ID + "22", ID + "24"
GENRES = ["Non-Fiction", "Fiction", "Children’s Books"]
FICTION_SUBS = [
    "Speculative Fiction",
    "Literary & Historical Fiction",
    "Genre Fiction",
    "Manga",
    "Graphics",
]


def add_book(admin, title, genre, sub, copies=1):
    admin.execute(
        "insert into books (library_id, title, copies, genre_id, subgenre_id)"
        " values (%s, %s, %s, %s, %s)",
        (pg.LIBRARY, title, copies, genre, sub),
    )


def books(admin):
    rows = admin.execute("select title, copies, genre_id::text, subgenre_id::text from books")
    return sorted(rows.fetchall())


def read(client):
    return client.get("/api/taxonomy").json()


def names(taxonomy):
    return [genre["name"] for genre in taxonomy["genres"]]


def subs(taxonomy, genre=FICTION):
    return next([s["name"] for s in g["subgenres"]] for g in taxonomy["genres"] if g["id"] == genre)


def change(client, action, **fields):
    """A change that must work. The reply must be the list as stored."""
    reply = client.post("/api/taxonomy", json={"action": action, **fields})
    assert reply.status_code == 200, reply.text
    assert reply.json() == read(client)
    return reply.json()


def refused(client, code, status, action, **fields):
    """A change that must fail and leave the list as it was."""
    before = read(client)
    reply = client.post("/api/taxonomy", json={"action": action, **fields})
    assert (reply.status_code, reply.json()["error"]["code"]) == (status, code), reply.text
    assert read(client) == before


def test_read(demo, owner, stranger, make_client):
    taxonomy = read(demo)
    assert read(owner) == taxonomy
    assert set(taxonomy) == {"genres"}
    assert set(taxonomy["genres"][0]) == {"id", "name", "subgenres"}
    assert set(taxonomy["genres"][0]["subgenres"][0]) == {"id", "name"}
    assert names(taxonomy) == GENRES
    assert subs(taxonomy) == FICTION_SUBS
    change(owner, "move_genre", id=CHILDREN, position=0)
    assert names(read(demo)) == ["Children’s Books", "Non-Fiction", "Fiction"]

    bad = make_client({"Authorization": "Bearer nope"}).get("/api/taxonomy")
    assert (bad.status_code, bad.json()["error"]["code"]) == (401, "unauthenticated")
    assert stranger.get("/api/taxonomy").status_code == 403


def test_owner_only(demo, stranger):
    rename = {"action": "rename_genre", "id": FICTION, "name": "Stories"}
    for client, status in ((demo, 401), (stranger, 403)):
        reply = client.post("/api/taxonomy", json=rename)
        assert (reply.status_code, reply.json()["error"]["code"]) == (status, "unauthenticated")
    assert names(read(demo)) == GENRES


def test_changes(admin, owner):
    add_book(admin, "Dune", FICTION, SPECULATIVE)

    added = change(owner, "add_genre", name="  Comics ", subgenre_name="Cafe\u0301")
    assert names(added) == [*GENRES, "Comics"]
    comics = added["genres"][-1]
    assert [s["name"] for s in comics["subgenres"]] == ["Caf\u00e9"]
    added = change(owner, "add_subgenre", genre_id=comics["id"], name="Strips")
    assert subs(added, comics["id"]) == ["Caf\u00e9", "Strips"]

    renamed = change(owner, "rename_genre", id=FICTION, name="Stories")
    assert renamed["genres"][1]["id"] == FICTION
    assert renamed["genres"][1]["name"] == "Stories"
    renamed = change(owner, "rename_subgenre", id=SPECULATIVE, name="speculative fiction")
    assert renamed["genres"][1]["subgenres"][0] == {
        "id": SPECULATIVE,
        "name": "speculative fiction",
    }
    assert books(admin) == [("Dune", 1, FICTION, SPECULATIVE)]


@pytest.mark.parametrize("position", [0, 1, 2, 3, 4, 5, 10**30])
def test_move(admin, owner, position):
    change(owner, "delete_subgenre", id=LITERARY)  # leaves a gap in the stored positions
    others = [n for n in FICTION_SUBS if n not in ("Manga", "Literary & Historical Fiction")]
    others.insert(min(position, 9), "Manga")
    assert subs(change(owner, "move_subgenre", id=MANGA, position=position)) == others
    stored = "select position from subgenres where genre_id = %s order by position"
    assert admin.execute(stored, (FICTION,)).fetchall() == [(0,), (1,), (2,), (3,)]

    others = ["Non-Fiction", "Children’s Books"]
    others.insert(min(position, 9), "Fiction")
    assert names(change(owner, "move_genre", id=FICTION, position=position)) == others


def test_duplicate_name(owner):
    refused(
        owner, "invalid_input", 422, "add_genre", name=" non-fiction ", subgenre_name="Anything"
    )
    refused(owner, "invalid_input", 422, "rename_genre", id=FICTION, name="NON-FICTION")
    refused(owner, "invalid_input", 422, "add_subgenre", genre_id=FICTION, name=" mANGA")
    refused(owner, "invalid_input", 422, "rename_subgenre", id=SPECULATIVE, name="manga ")
    # The same sub-genre name in another genre is fine.
    change(owner, "add_subgenre", genre_id=NON_FICTION, name="Manga")


@pytest.mark.parametrize(("action", "id"), [("delete_subgenre", MANGA), ("delete_genre", FICTION)])
def test_in_use(admin, owner, action, id):
    add_book(admin, "Akira", FICTION, MANGA, 2)
    before = books(admin)
    refused(owner, "genre_in_use", 409, action, id=id)
    refused(owner, "genre_in_use", 409, action, id=id, move_books_to=None)
    refused(owner, "not_found", 404, action, id=id, move_books_to=str(uuid4()))
    assert books(admin) == before


def test_move_and_delete(admin, owner):
    add_book(admin, "Akira", FICTION, MANGA, 2)
    add_book(admin, "Dune", FICTION, SPECULATIVE, 3)
    add_book(admin, "Diary", NON_FICTION, BIOGRAPHY, 4)

    after = change(owner, "delete_subgenre", id=MANGA, move_books_to=SPECULATIVE)
    assert "Manga" not in subs(after)
    assert books(admin) == [
        ("Akira", 2, FICTION, SPECULATIVE),
        ("Diary", 4, NON_FICTION, BIOGRAPHY),
        ("Dune", 3, FICTION, SPECULATIVE),
    ]
    after = change(owner, "delete_genre", id=FICTION, move_books_to=BIOGRAPHY)
    assert names(after) == ["Non-Fiction", "Children’s Books"]
    assert books(admin) == [
        ("Akira", 2, NON_FICTION, BIOGRAPHY),
        ("Diary", 4, NON_FICTION, BIOGRAPHY),
        ("Dune", 3, NON_FICTION, BIOGRAPHY),
    ]
    # Without books no target is needed.
    assert names(change(owner, "delete_genre", id=CHILDREN)) == ["Non-Fiction"]


def test_keep_rules(admin, owner):
    add_book(admin, "Akira", FICTION, MANGA)
    refused(owner, "invalid_input", 422, "delete_subgenre", id=MANGA, move_books_to=MANGA)
    for target in (MANGA, SPECULATIVE):
        refused(owner, "invalid_input", 422, "delete_genre", id=FICTION, move_books_to=target)

    change(owner, "delete_genre", id=CHILDREN)
    change(owner, "delete_genre", id=NON_FICTION)
    only = change(owner, "add_genre", name="Comics", subgenre_name="Strips")["genres"][-1]
    last_sub = only["subgenres"][0]["id"]
    refused(owner, "invalid_input", 422, "delete_subgenre", id=last_sub)
    change(owner, "delete_genre", id=FICTION, move_books_to=last_sub)
    refused(owner, "invalid_input", 422, "delete_genre", id=only["id"])


@pytest.mark.parametrize(
    ("action", "fields"),
    [
        ("rename_genre", {"id": MANGA, "name": "X"}),
        ("rename_subgenre", {"id": FICTION, "name": "X"}),
        ("move_genre", {"id": MANGA, "position": 0}),
        ("move_subgenre", {"id": FICTION, "position": 0}),
        ("add_subgenre", {"genre_id": MANGA, "name": "X"}),
        ("delete_genre", {"id": MANGA}),
        ("delete_subgenre", {"id": FICTION}),
    ],
)
def test_missing(owner, action, fields):
    refused(owner, "not_found", 404, action, **fields)


@pytest.mark.parametrize(
    "body",
    [
        {},
        [],
        {"action": "nope"},
        {"action": "add_genre", "name": "X"},
        {"action": "add_genre", "name": "X", "subgenre_name": " \u3000"},
        {"action": "rename_genre", "id": FICTION, "name": ""},
        {"action": "rename_genre", "id": FICTION, "name": "x" * 121},
        {"action": "rename_genre", "id": FICTION, "name": "a\0b"},
        {"action": "rename_genre", "id": "1", "name": "X"},
        {"action": "rename_genre", "id": FICTION, "name": "X", "position": 1},
        {"action": "move_genre", "id": FICTION, "position": -1},
        {"action": "move_genre", "id": FICTION, "position": True},
        {"action": "move_genre", "id": FICTION, "position": None},
        {"action": "delete_genre", "id": FICTION, "move_books_to": "x"},
    ],
)
def test_validation(owner, body):
    before = read(owner)
    reply = owner.post("/api/taxonomy", json=body)
    assert (reply.status_code, reply.json()["error"]["code"]) == (422, "invalid_input")
    assert read(owner) == before


def test_longest_name(owner):
    name = "x" * 120
    assert name in names(change(owner, "rename_genre", id=FICTION, name=f"  {name}  "))


def test_concurrent(owner):
    def delete(genre):
        body = {"action": "delete_genre", "id": genre}
        return owner.post("/api/taxonomy", json=body).status_code

    with ThreadPoolExecutor(3) as pool:
        codes = list(pool.map(delete, (NON_FICTION, FICTION, CHILDREN)))
    assert sorted(codes) == [200, 200, 422]
    assert len(read(owner)["genres"]) == 1
