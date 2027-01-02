import random
from uuid import uuid4

import psycopg
import pytest

from app.errors import AppError
from tests import pg

SUB = "00000000-0000-4000-8000-000000000021"
GENRE = "00000000-0000-4000-8000-000000000020"

# The whole list. A function that is not here, or has other callers, fails.
CALLERS = {
    "book_match": {"authenticated"},
    "book_json": {"authenticated"},
    "my_library": {"authenticated"},
    "get_taxonomy": {"anon", "authenticated"},
    "find_books": {"authenticated"},
    "list_books": {"authenticated"},
    "save_books": {"authenticated"},
    "match_books": {"authenticated"},
    "import_books": {"authenticated"},
    "list_imports": {"authenticated"},
    "remove_import": {"authenticated"},
    "edit_book": {"authenticated"},
    "delete_book": {"authenticated"},
    "change_taxonomy": {"authenticated"},
    "claim_demo_usage": {"service_role"},
    "claim_ai_request": {"service_role"},
    "complete_ai_request": {"service_role"},
    "release_ai_request": {"service_role"},
}


def add_book(admin, title, author="", publisher=""):
    admin.execute(
        "insert into books (library_id, title, author, publisher, copies, genre_id, subgenre_id)"
        " values (%s, %s, %s, %s, 1, %s, %s)",
        (pg.LIBRARY, title, author, publisher, GENRE, SUB),
    )


def as_role(url, role, query, sub=None):
    with psycopg.connect(url) as conn:
        conn.execute(f"set local role {role}")
        claims = f'{{"sub": "{sub}"}}' if sub else ""
        conn.execute("select set_config('request.jwt.claims', %s, true)", (claims,))
        return conn.execute(query).fetchall()


def test_migrations_and_seed(admin):
    assert admin.execute("select count(*) from genres").fetchone() == (3,)
    assert admin.execute("select count(*) from subgenres").fetchone() == (11,)


def test_rls_enabled(admin):
    query = (
        "select relname from pg_class where relnamespace = 'public'::regnamespace"
        " and relkind = 'r' and not relrowsecurity"
    )
    assert admin.execute(query).fetchall() == []


def test_anon_access(admin, db_url, anon_db):
    add_book(admin, "Dune")
    assert len(anon_db.rpc("get_taxonomy")["genres"]) == 3
    for table in (
        "books",
        "library_members",
        "libraries",
        "receipts",
        "history",
        "ai_result_cache",
        "demo_usage",
        "ai_requests",
    ):
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            as_role(db_url, "anon", f"select * from public.{table}")


@pytest.mark.parametrize("table", ["books", "receipts", "history", "genres", "subgenres"])
def test_no_direct_writes(db_url, table):
    as_role(db_url, "authenticated", f"select * from public.{table}", pg.OWNER)  # may read
    for query in (
        f"insert into public.{table} default values",
        f"update public.{table} set library_id = library_id",
        f"delete from public.{table}",
    ):
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            as_role(db_url, "authenticated", query, pg.OWNER)


def test_owner_reads_receipts(admin, db_url):
    add_book(admin, "Dune")
    admin.execute(
        "insert into receipts (library_id, receipt, actor, book_id)"
        " select library_id, gen_random_uuid(), %s, id from books",
        (pg.OWNER,),
    )
    count = "select count(*) from public.receipts"
    assert as_role(db_url, "authenticated", count, pg.OWNER) == [(1,)]
    assert as_role(db_url, "authenticated", count, pg.STRANGER) == [(0,)]


def test_non_member(admin, db_url):
    add_book(admin, "Dune")
    books = "select title from public.books"
    assert as_role(db_url, "authenticated", books, pg.OWNER) == [("Dune",)]
    assert as_role(db_url, "authenticated", books, pg.STRANGER) == []
    # Every definer function refuses a signed-in account that is not the owner.
    definers = admin.execute(
        "select proname, pronargs, oid::regprocedure::text, proargtypes::regtype[]::text[]"
        " from pg_proc where pronamespace = 'public'::regnamespace and prosecdef"
    ).fetchall()
    for name, _, _, types in definers:
        samples = {"uuid": f"'{uuid4()}'::uuid", "jsonb": "'[]'::jsonb"}
        args = ", ".join(samples[t] for t in types)
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            as_role(db_url, "authenticated", f"select public.{name}({args})", pg.STRANGER)


def test_function_grants(admin):
    rows = admin.execute(
        "select p.proname, r.rolname from pg_proc p"
        " cross join (values ('anon'), ('authenticated'), ('service_role')) r(rolname)"
        " where p.pronamespace = 'public'::regnamespace"
        " and has_function_privilege(r.rolname, p.oid, 'execute')"
    ).fetchall()
    found: dict[str, set[str]] = {}
    for name, role in rows:
        found.setdefault(name, set()).add(role)
    assert found == {name: CALLERS.get(name) for name in found}


def test_search_path(admin):
    query = (
        "select proname from pg_proc where pronamespace = 'public'::regnamespace"
        """ and not coalesce(proconfig, '{}') @> array['search_path=""']"""
    )
    assert admin.execute(query).fetchall() == []


def test_one_owner(admin):
    with pytest.raises(psycopg.errors.UniqueViolation):
        admin.execute("insert into library_members values (%s, %s)", (pg.LIBRARY, pg.STRANGER))


def test_book_match(admin):
    spaces = [0x85, 0xA0, 0x1680, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0x20]
    spaces += [*range(0x09, 0x0E), *range(0x2000, 0x200B)]
    for code in spaces:
        value = f"{chr(code)}A{chr(code) * 2}b "
        assert admin.execute("select book_match(%s)", (value,)).fetchone() == ("a b",)
    row = admin.execute("select book_match('É, Éa!'), book_match('E')").fetchone()
    assert row == ("é, éa!", "e")


def test_long_identity(admin):
    def text():
        return "".join(chr(random.randint(0x4E00, 0x9FFF)) for _ in range(1000))

    first = (text(), text(), text())
    add_book(admin, *first)
    add_book(admin, text(), text(), text())
    with pytest.raises(psycopg.errors.UniqueViolation):
        add_book(admin, *first)


def test_find_books(admin, owner_db):
    add_book(admin, "Dune", "Frank Herbert")
    items = [
        {"id": "a", "title": " DUNE", "author": "frank  herbert", "publisher": ""},
        {"id": "b", "title": "Dune", "author": "", "publisher": ""},
    ]
    found = owner_db.rpc("find_books", {"p_items": items})
    assert [row["id"] for row in found] == ["a"]
    assert found[0]["book"]["genre"] == "Fiction"
    assert found[0]["book"]["subgenre_id"] == SUB


def test_cache_round_trip(admin, owner_db):
    owner_db.cache_put({"k": {"a": 1}})
    owner_db.cache_put({"k": {"a": 2}})
    assert owner_db.cache_get(["k", "x"]) == {"k": {"a": 2}}
    admin.execute("update ai_result_cache set expires_at = now() - interval '1 second'")
    assert owner_db.cache_get(["k"]) == {}


def test_plain_results(owner_db):
    assert owner_db.rpc("find_books", {"p_items": []}) == []
    assert owner_db.rpc("my_library") == pg.LIBRARY


def test_functions_refuse_blank_names(admin, owner_db):
    add_book(admin, "Dune")
    book = str(admin.execute("select id from books").fetchone()[0])
    refused = [
        ("edit_book", {"p_id": book, "p_changes": {"title": "\u00a0"}}),
        ("edit_book", {"p_id": book, "p_changes": {"copies": 2147483647}}),
        (
            "change_taxonomy",
            {"p_input": {"action": "rename_genre", "id": GENRE, "name": "\u00a0"}},
        ),
    ]
    for function, args in refused:
        with pytest.raises(AppError) as raised:
            owner_db.rpc(function, args)
        assert raised.value.code == "invalid_input"
