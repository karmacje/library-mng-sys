from uuid import uuid4

import pytest

from app import store
from app.auth import Caller
from app.errors import AppError
from tests import pg
from tests.test_extract import cover, image

OWNER = Caller("owner", pg.OWNER, pg.OWNER_TOKEN)
ZERO = {"input_tokens": 0, "output_tokens": 0}
USED = {"input_tokens": 9, "output_tokens": 3}
JPEG = image()
COVER = ["image/jpeg", "abc"]


@pytest.fixture
def lookup(owner_db, settings):
    """Calls store.with_cache; `lookup.sent` lists the IDs given to each AI run."""

    def call(inputs=None, *, caller=OWNER, row=None, **changes):
        def run(ids):
            call.sent.append(ids)
            return {i: row or {"status": "ready", "run": len(call.sent)} for i in ids}, USED

        options = {"kind": "extract", "prompt_version": "1", "taxonomy": None, "skip_cache": False}
        inputs = inputs or {"a": COVER}
        return store.with_cache(
            owner_db, settings, caller, inputs=inputs, run=run, **options | changes
        )

    call.sent = []
    return call


def test_hit(lookup):
    first, usage = lookup()
    assert usage == USED
    assert lookup({"b": COVER}) == ({"b": first["a"]}, ZERO)
    # Only the miss is sent.
    rows, usage = lookup({"c": COVER, "d": ["image/png", "abc"]})
    assert rows == {"c": first["a"], "d": {"status": "ready", "run": 2}}
    assert usage == USED
    assert lookup.sent == [["a"], ["d"]]


def test_key_parts(lookup, settings):
    genres = {"genres": [{"id": "1", "name": "Fiction", "subgenres": []}]}
    renamed = {"genres": [{"id": "1", "name": "Novels", "subgenres": []}]}
    variants = [
        {},
        {"prompt_version": "2"},
        {"kind": "classify"},
        {"taxonomy": genres},
        {"taxonomy": renamed},
    ]
    for variant in variants * 2:
        lookup(**variant)
    assert len(lookup.sent) == len(variants)
    settings.gemini_model = "other-model"
    lookup()
    assert len(lookup.sent) == len(variants) + 1


def test_skip_cache(lookup):
    lookup()
    fresh, usage = lookup(skip_cache=True)
    assert (fresh["a"]["run"], usage) == (2, USED)
    assert lookup() == (fresh, ZERO)


@pytest.mark.parametrize(
    ("row", "runs"),
    [
        ({"status": "ready"}, 1),
        ({"status": "needs_attention"}, 1),
        ({"status": "unreadable"}, 2),
        ({"status": "non_book"}, 2),
        ({"status": "error", "error": "refused"}, 2),
        ({"error": "invalid_model_reply"}, 2),
    ],
)
def test_only_success_cached(lookup, row, runs):
    assert lookup(row=row)[0] == lookup(row=row)[0] == {"a": row}
    assert len(lookup.sent) == runs


def test_expired(lookup, admin):
    lookup()
    days = admin.execute("select expires_at - now() from ai_result_cache").fetchone()[0].days
    assert days in (29, 30)
    admin.execute("update ai_result_cache set expires_at = now() - interval '1 second'")
    lookup({"b": ["image/png", "new"]})
    assert admin.execute("select count(*) from ai_result_cache").fetchone() == (1,)
    lookup()
    assert lookup.sent == [["a"], ["b"], ["a"]]


@pytest.mark.parametrize(
    "error", [AppError("database_unavailable", "private"), ValueError("private")]
)
def test_cache_failure(lookup, owner_db, monkeypatch, caplog, error):
    def fail(*args):
        raise error

    monkeypatch.setattr(owner_db, "cache_get", fail)
    monkeypatch.setattr(owner_db, "cache_put", fail)
    assert lookup() == ({"a": {"status": "ready", "run": 1}}, USED)
    assert "cache read failed" in caplog.text and "cache write failed" in caplog.text
    assert "private" not in caplog.text


def test_demo_never_cached(lookup, owner_db, monkeypatch):
    touched = []
    monkeypatch.setattr(owner_db, "cache_get", lambda *args: touched.append(args))
    monkeypatch.setattr(owner_db, "cache_put", lambda *args: touched.append(args))
    demo = Caller("demo")
    assert lookup(caller=demo)[1] == lookup(caller=demo)[1] == USED
    assert touched == []


def classify(client, title="Dune", item_id="a", **extra):
    book = {"id": item_id, "title": title, "author": "", "publisher": ""}
    body = {"request_id": str(uuid4()), "items": [book]} | extra
    reply = client.post("/api/classify", json=body).json()
    return reply["items"][0], reply["usage"]


def test_api_classify(owner, generate, admin):
    first, usage = classify(owner)
    assert usage["input_tokens"] > 0
    assert classify(owner, item_id="b") == (first | {"id": "b"}, ZERO)
    assert len(generate.calls) == 1

    classify(owner, skip_cache=True)
    assert len(generate.calls) == 2
    admin.execute("update genres set name = 'Novels' where name = 'Fiction'")
    classify(owner)
    assert len(generate.calls) == 3


def test_api_extract(owner, generate):
    def extract(*items):
        reply = owner.post("/api/extract", json={"request_id": str(uuid4()), "items": items})
        return reply.json()["items"], reply.json()["usage"]

    [first], usage = extract(cover("a", JPEG))
    assert usage["input_tokens"] > 0
    assert extract(cover("b", JPEG)) == ([first | {"id": "b"}], ZERO)
    # A hit, a broken cover and a miss: only the miss is sent.
    items, usage = extract(cover("c", JPEG), cover("d", b"broken"), cover("e"))
    assert [item["status"] for item in items] == ["ready", "error", "ready"]
    assert items[0] == first | {"id": "c"}
    assert usage["input_tokens"] > 0
    sent = [c for c in generate.calls[-1]["contents"] if isinstance(c, str)]
    assert (len(generate.calls), sent) == (2, ["Cover ID: e"])


def test_api_demo_has_no_cache(owner, demo, generate, admin):
    classify(demo)
    assert admin.execute("select count(*) from ai_result_cache").fetchone() == (0,)
    classify(owner)
    classify(demo)
    assert len(generate.calls) == 3
