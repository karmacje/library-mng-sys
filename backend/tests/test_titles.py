import json
from pathlib import Path

import psycopg
import pytest

from app.ai.extract_prompt import EXTRACT_PROMPT_VERSION, EXTRACT_SYSTEM
from app.routers import extract
from app.routers.classify import book_match
from tests import pg
from tests.test_classify import add_book, item, post
from tests.test_extract import body, cover
from tests.test_save import refused, results, row, save

OLD = "THE AUTHENTIC CAREER Following the Path"
NEW = "The Authentic Career: Following the Path"


def test_prompt_version(owner, generate, monkeypatch):
    for words in ('Then ": " and the', "title case", "special way", "advertising", "Never invent"):
        assert words in EXTRACT_SYSTEM
    assert "accents and punctuation" in EXTRACT_SYSTEM

    # A reading that was cached with the old prompt is not used again.
    photo = cover("a")
    with monkeypatch.context() as old:
        old.setattr(extract, "EXTRACT_PROMPT_VERSION", "1")
        owner.post("/api/extract", json=body(photo))
    for _ in range(2):
        assert owner.post("/api/extract", json=body(photo)).status_code == 200
    assert EXTRACT_PROMPT_VERSION != "1" and len(generate.calls) == 2


def test_colon_is_a_space(owner_db, admin, owner):
    add_book(admin, "a b")
    sent = [item(title, title) for title in ("a: b", "A :  B", "a:b", "a-b")]
    found = owner_db.rpc("find_books", {"p_items": sent})
    assert {match["id"] for match in found} == {"a: b", "A :  B", "a:b"}
    # The same inside one batch.
    items = post(owner, [item("1", "c d"), item("2", "C: D"), item("3", "c-d")]).json()["items"]
    assert [one.get("duplicate") for one in items] == [None, {"type": "batch", "of": "1"}, None]
    # Nothing but colons is no title.
    refused(save(owner, row(" : ")), 422, "invalid_input")


def test_same_rule(admin):
    query = "select book_match(%s)"
    # `tests/match.test.ts` reads the same file.
    file = Path(__file__).parents[2] / "tests" / "book-match.json"
    examples = json.loads(file.read_text("utf-8"))
    for rule in (book_match, lambda text: admin.execute(query, (text,)).fetchone()[0]):
        assert [[text, rule(text)] for text, _ in examples] == examples
    # Not in the file, because PostgreSQL on Windows keeps these two capitals. On Linux it does not.
    assert book_match("İSTANBUL ẞ") == "istanbul ß"


def test_old_form_is_found(owner, admin):
    # Saved before the migration, so the index still holds the old form.
    first = (pg.MIGRATIONS / "20270101000100_catalog.sql").read_text("utf-8")
    start = first.index("create function public.book_match")
    old_rule = first[start : first.index("$$;", start) + 3]
    admin.execute(old_rule.replace("create", "create or replace", 1))
    add_book(admin, OLD, "MAGGIE CRADDOCK")
    admin.execute((pg.MIGRATIONS / "20270102000100_titles.sql").read_text("utf-8"))

    new = {"title": NEW, "author": "Maggie Craddock"}
    found = post(owner, [item("a", NEW, "Maggie Craddock")]).json()["items"][0]["duplicate"]
    assert (found["type"], found["book"]["title"]) == ("catalog", OLD)
    refused(save(owner, row(**new)), 409, "duplicate")
    with pytest.raises(psycopg.errors.UniqueViolation):
        add_book(admin, NEW, "Maggie Craddock")
    assert results(save(owner, row(**new, duplicate_action="add_copy"))) == ["copies_added"]
    assert admin.execute("select title, copies from books").fetchall() == [(OLD, 3)]
