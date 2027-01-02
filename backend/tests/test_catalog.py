import csv
import io
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import pytest

from tests import pg

FICTION = "00000000-0000-4000-8000-000000000020"
SPECULATIVE = "00000000-0000-4000-8000-000000000021"
MANGA = "00000000-0000-4000-8000-000000000024"
NON_FICTION = "00000000-0000-4000-8000-000000000010"
HISTORY = "00000000-0000-4000-8000-000000000011"
GENRE_OF = {SPECULATIVE: FICTION, MANGA: FICTION, HISTORY: NON_FICTION}
COLUMNS = ["title", "author", "publisher", "copies", "genre", "sub_genre"]


@pytest.fixture
def add(admin):
    def add(title, author="", publisher="", copies=1, sub=SPECULATIVE) -> str:
        return str(
            admin.execute(
                "insert into books"
                " (library_id, title, author, publisher, copies, genre_id, subgenre_id)"
                " values (%s, %s, %s, %s, %s, %s, %s) returning id",
                (pg.LIBRARY, title, author, publisher, copies, GENRE_OF[sub], sub),
            ).fetchone()[0]
        )

    return add


def titles(reply) -> list[str]:
    assert reply.status_code == 200, reply.text
    return [book["title"] for book in reply.json()["items"]]


def code(reply, status) -> str:
    assert reply.status_code == status, reply.text
    return reply.json()["error"]["code"]


def rows(reply) -> list[list[str]]:
    assert reply.status_code == 200, reply.text
    return list(csv.reader(io.StringIO(reply.content.decode("utf-8-sig"), newline="")))


def test_owner_only(demo, stranger, owner, add):
    id = add("Dune")
    calls = [
        ("GET", "/api/books", None),
        ("GET", "/api/books/export", None),
        ("PATCH", f"/api/books/{id}", {"copies": 9}),
        ("DELETE", f"/api/books/{id}", None),
    ]
    for method, url, body in calls:
        assert code(demo.request(method, url, json=body), 401) == "unauthenticated"
        assert code(stranger.request(method, url, json=body), 403) == "unauthenticated"
    assert owner.get("/api/books").json()["items"][0]["copies"] == 1


def test_filters(owner, add):
    id = add("Élan 100%", "Ann_Lee", "Viking", 2, MANGA)
    add("Elan 1000", "AnnaLee", "Penguin")
    add("Rome", "Mary Beard", "Viking", 1, HISTORY)

    def search(**params):
        return titles(owner.get("/api/books", params=params))

    assert owner.get("/api/books", params={"q": "élan"}).json() == {
        "items": [
            {
                "id": id,
                "title": "Élan 100%",
                "author": "Ann_Lee",
                "publisher": "Viking",
                "copies": 2,
                "genre_id": FICTION,
                "genre": "Fiction",
                "subgenre_id": MANGA,
                "subgenre": "Manga",
                "photos": [],
            }
        ],
        "total": 1,
        "copies": 2,
        "page": 1,
        "pages": 1,
    }
    assert search(q="ÉLAN") == ["Élan 100%"]
    assert search(q="E\u0301lan") == ["Élan 100%"]
    assert search(q="100%") == ["Élan 100%"]
    assert search(q="ann_") == ["Élan 100%"]
    assert search(q="\\") == []
    assert search(q="beard viking") == ["Rome"]  # across author and publisher
    assert sorted(search(q=" VIKING ")) == ["Rome", "Élan 100%"]
    assert len(search(q="")) == 3
    assert len(search(genre_id=FICTION)) == 2
    assert search(subgenre_id=MANGA) == ["Élan 100%"]
    assert search(q="viking", genre_id=NON_FICTION) == ["Rome"]
    assert search(genre_id=NON_FICTION, subgenre_id=MANGA) == []
    assert search(genre_id=str(uuid4())) == []


def test_bad_query(owner):
    for query in (
        "q=" + "a" * 201,
        "q=a%00b",
        "genre_id=x",
        "subgenre_id=",
        "sort=author",
        "page=0",
        "page=100001",
        "page=x",
        "limit=5",
    ):
        for url in ("/api/books", "/api/books/export"):
            assert code(owner.get(f"{url}?{query}"), 422) == "invalid_input"
    assert code(owner.get("/api/books/export?page=1"), 422) == "invalid_input"
    assert owner.get("/api/books?page=100000&q=" + "a" * 200).status_code == 200


def test_paging_sort(owner, add):
    empty = owner.get("/api/books", params={"page": 7}).json()
    assert empty == {"items": [], "total": 0, "copies": 0, "page": 1, "pages": 1}

    names = [f"{'B' if i % 2 else 'b'}ook {i:02}" for i in range(49)]
    for i, name in reversed(list(enumerate(names))):
        add(name, copies=i % 3 + 1)
    pages = [owner.get("/api/books", params={"page": n}).json() for n in (1, 2, 3, 99)]
    assert [len(page["items"]) for page in pages] == [24, 24, 1, 1]
    assert [page["page"] for page in pages] == [1, 2, 3, 3]
    # 1, 2 and 3 copies in turn. All of them, on every page.
    assert {(page["total"], page["copies"], page["pages"]) for page in pages} == {(49, 97, 3)}
    assert [book["title"] for page in pages[:3] for book in page["items"]] == names

    by_copies = [
        book
        for n in (1, 2, 3)
        for book in owner.get("/api/books", params={"sort": "copies", "page": n}).json()["items"]
    ]
    expected = sorted(range(49), key=lambda i: (-(i % 3 + 1), i))
    assert [book["title"] for book in by_copies] == [names[i] for i in expected]


def test_exact_page(owner, add):
    for i in range(24):
        add(f"Book {i}")
    reply = owner.get("/api/books", params={"page": 2}).json()
    assert (len(reply["items"]), reply["page"], reply["pages"]) == (24, 1, 1)


def test_csv_format(owner, add):
    add('Say "é", twice', "Ann\nLee", "", 3, MANGA)
    add("Rome", sub=HISTORY)
    reply = owner.get("/api/books/export", params={"genre_id": FICTION, "q": "TWICE"})
    assert reply.headers["content-type"] == "text/csv; charset=utf-8"
    assert reply.headers["content-disposition"] == 'attachment; filename="catalog.csv"'
    assert reply.content == (
        b"\xef\xbb\xbf"
        b'"title","author","publisher","copies","genre","sub_genre"\r\n'
        + '"Say ""é"", twice","Ann\nLee","","3","Fiction","Manga"\r\n'.encode()
    )
    assert [row[0] for row in rows(owner.get("/api/books/export?sort=copies"))] == [
        "title",
        'Say "é", twice',
        "Rome",
    ]
    assert rows(owner.get("/api/books/export?q=nothing")) == [COLUMNS]


def test_csv_formulas(owner, add, admin):
    risky = ["=1+1", "+1", "-1", "@SUM(A1)", "\tx", "\ry", "\nz", "  =1", "\u00a0=2"]
    for i, text in enumerate(risky):
        add(text, text, text, copies=100 - i)
    add("a=1", "x-y", "'quoted", copies=1)
    admin.execute("update genres set name = '=Fiction' where id = %s", (FICTION,))
    admin.execute("update subgenres set name = '@Sub' where id = %s", (SPECULATIVE,))
    found = rows(owner.get("/api/books/export?sort=copies"))[1:]
    for text, row in zip(risky, found, strict=False):
        assert row[:3] == [f"'{text}"] * 3
        assert row[4:] == ["'=Fiction", "'@Sub"]
    assert found[-1][:3] == ["a=1", "x-y", "'quoted"]


def test_csv_all_rows(owner, admin):
    admin.execute(
        "insert into books (library_id, title, copies, genre_id, subgenre_id)"
        " select %s, 'Book ' || n, 1, %s, %s from generate_series(1, 1500) n",
        (pg.LIBRARY, FICTION, MANGA),
    )
    found = rows(owner.get("/api/books/export"))
    assert len(found) == 1501
    assert {row[0] for row in found[1:]} == {f"Book {n}" for n in range(1, 1501)}


def test_edit(owner, add, admin):
    id = add("Dune", "Frank Herbert", "Ace")
    other = add("Emma", "Jane Austen", "Ace", 4, HISTORY)
    url = f"/api/books/{id}"

    changed = owner.patch(
        url, json={"title": " Dune II ", "author": "", "copies": 5, "subgenre_id": HISTORY}
    )
    assert changed.status_code == 200
    assert changed.json() == {
        "id": id,
        "title": "Dune II",
        "author": "",
        "publisher": "Ace",
        "copies": 5,
        "genre_id": NON_FICTION,
        "genre": "Non-Fiction",
        "subgenre_id": HISTORY,
        "subgenre": "Biography, History & Society",
        "photos": [],
    }
    assert owner.get("/api/books?q=dune").json()["items"] == [changed.json()]
    actor, action, before, after = admin.execute(
        "select actor::text, action, before_record, after_record from history"
    ).fetchone()
    assert (actor, action, before["title"], after) == (
        pg.OWNER,
        "edited",
        "Dune",
        changed.json(),
    )
    assert admin.execute(
        "select updated_at > created_at from books where id = %s", (id,)
    ).fetchone() == (True,)

    clash = owner.patch(url, json={"title": "EMMA", "author": "jane  austen", "copies": 1})
    assert code(clash, 409) == "duplicate"
    assert [item["book"]["id"] for item in clash.json()["error"]["items"]] == [other]
    assert owner.get("/api/books?q=dune").json()["items"] == [changed.json()]
    assert admin.execute("select count(*) from history").fetchone() == (1,)

    assert owner.patch(url, json={"title": "DUNE ii"}).json()["title"] == "DUNE ii"


def test_edit_refused(owner, add):
    id = add("Dune")
    url = f"/api/books/{id}"
    before = owner.get("/api/books").json()
    for body in (
        {},
        [],
        {"title": None},
        {"title": " \u3000 "},
        {"title": "x" * 1001},
        {"title": "a\0b"},
        {"author": None},
        {"copies": None},
        {"copies": 0},
        {"copies": 1_000_001},
        {"copies": "2"},
        {"copies": 2.0},
        {"copies": True},
        {"subgenre_id": None},
        {"subgenre_id": "x"},
        {"copies": 2, "genre_id": FICTION},
        {"copies": 2, "id": id},
    ):
        assert code(owner.patch(url, json=body), 422) == "invalid_input"
    assert code(owner.patch("/api/books/x", json={"copies": 2}), 422) == "invalid_input"
    missing = {"copies": 2, "subgenre_id": str(uuid4())}
    assert code(owner.patch(url, json=missing), 404) == "not_found"
    assert code(owner.patch(f"/api/books/{uuid4()}", json={"copies": 2}), 404) == "not_found"
    assert owner.get("/api/books").json() == before


def test_concurrent_edits(owner, add):
    """Two Books renamed to the same title at once: one wins, the other is a duplicate."""
    ids = [add(f"Book {i}") for i in range(6)]
    with ThreadPoolExecutor(6) as pool:
        replies = list(
            pool.map(lambda id: owner.patch(f"/api/books/{id}", json={"title": "Same"}), ids)
        )
    assert sorted(reply.status_code for reply in replies) == [200] + [409] * 5


def test_delete(owner, add, admin):
    item = {
        "receipt": str(uuid4()),
        "title": "Dune",
        "author": "",
        "publisher": "",
        "subgenre_id": SPECULATIVE,
        "copies": 1,
    }
    save = {"request_id": str(uuid4()), "items": [item]}
    id = owner.post("/api/books/save", json=save).json()["items"][0]["book_id"]
    kept = add("Emma")
    admin.execute("delete from history")

    reply = owner.delete(f"/api/books/{id}")
    assert (reply.status_code, reply.content) == (204, b"")
    assert code(owner.delete(f"/api/books/{id}"), 404) == "not_found"
    assert code(owner.patch(f"/api/books/{id}", json={"copies": 2}), 404) == "not_found"
    assert code(owner.delete("/api/books/x"), 422) == "invalid_input"
    [(action, before, after)] = admin.execute(
        "select action, before_record, after_record from history"
    ).fetchall()
    assert (action, before["id"], after) == ("deleted", id, None)

    retried = owner.post("/api/books/save", json=save)
    assert retried.json()["items"] == [
        {"receipt": item["receipt"], "result": "already_saved", "book_id": None}
    ]
    assert [book["id"] for book in owner.get("/api/books").json()["items"]] == [kept]
