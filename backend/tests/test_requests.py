from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4

import psycopg
import pytest
from fastapi import Request

from app import demo, store
from app.ai.gemini import ModelReply
from app.auth import Caller
from app.errors import AppError
from tests import pg
from tests.test_extract import cover

OWNER = Caller("owner", pg.OWNER, pg.OWNER_TOKEN)
DEMO = Caller("demo")
READY = {"items": [{"id": "a", "status": "ready"}], "usage": {"input_tokens": 7}}
FAILED = {"items": [{"id": "a", "status": "error", "error": "refused"}]}


@pytest.fixture
def once(owner_db, settings):
    """Calls store.once; `once.calls` counts the runs of `work`."""

    def call(reply=READY, *, caller=OWNER, endpoint="extract", request_id=None, **payload):
        def work():
            call.calls += 1
            if isinstance(reply, Exception):
                raise reply
            return reply

        request = Request({"type": "http", "headers": [], "client": ("203.0.113.9", 1)})
        body = {"request_id": request_id or call.request_id, **payload}
        return store.once(owner_db, settings, request, caller, endpoint, body, work)

    call.calls = 0
    call.request_id = str(uuid4())
    return call


def claim(db, request_id, name="owner:x", payload_hash="h"):
    args = {"p_caller": name, "p_endpoint": "extract", "p_request_id": request_id}
    return db.rpc("claim_ai_request", {**args, "p_hash": payload_hash}, secret=True)


def finish(db, action, request_id, token, **extra):
    args = {"p_caller": "owner:x", "p_endpoint": "extract", "p_request_id": request_id}
    db.rpc(f"{action}_ai_request", {**args, "p_token": token, **extra}, secret=True)


def age(admin, interval):
    admin.execute("update ai_requests set claimed_at = now() - %s::interval", (interval,))


def code_of(call, *args, **kwargs):
    with pytest.raises(AppError) as raised:
        call(*args, **kwargs)
    return raised.value.code


@pytest.mark.parametrize("caller", [OWNER, DEMO])
def test_replay(once, caller):
    first = once(caller=caller, title="É", skip_cache=False)
    # Key order does not matter.
    assert once({"items": []}, caller=caller, skip_cache=False, title="É") == first == READY
    assert once.calls == 1


def test_scope(once):
    """The ID is per caller and endpoint."""
    once()
    once(endpoint="classify")
    once(caller=DEMO)
    once(caller=Caller("owner", pg.STRANGER))
    assert once.calls == 4


def test_mismatch(once):
    once(title="Dune")
    assert code_of(once, title="Emma") == "invalid_input"
    assert once.calls == 1


def test_in_flight(once, admin):
    once()
    admin.execute("update ai_requests set reply = null")
    with pytest.raises(AppError) as raised:
        once()
    assert (raised.value.code, raised.value.retry_after) == ("rate_limited", 5)
    assert once.calls == 1


def test_stale_takeover(owner_db, admin):
    request_id = str(uuid4())
    old = claim(owner_db, request_id)["token"]
    age(admin, "140 seconds")
    assert claim(owner_db, request_id) == {"state": "in_flight"}
    age(admin, "151 seconds")
    assert claim(owner_db, request_id, payload_hash="other") == {"state": "mismatch"}
    new = claim(owner_db, request_id)
    assert new["state"] == "claimed" and new["token"] != old

    finish(owner_db, "complete", request_id, old, p_reply={"from": "old"})
    finish(owner_db, "release", request_id, old)
    assert claim(owner_db, request_id) == {"state": "in_flight"}
    finish(owner_db, "complete", request_id, new["token"], p_reply={"from": "new"})
    assert claim(owner_db, request_id) == {"state": "done", "reply": {"from": "new"}}


@pytest.mark.parametrize("failure", [AppError("timeout"), ValueError("x"), FAILED])
def test_failure_releases(once, admin, failure):
    if isinstance(failure, Exception):
        with pytest.raises(type(failure)):
            once(failure)
    else:
        assert once(failure) == FAILED
    assert admin.execute("select count(*) from ai_requests").fetchone() == (0,)
    assert once() == READY
    assert once.calls == 2


def test_partial_failure_is_kept(once):
    partial = {"items": FAILED["items"] + READY["items"]}
    assert once(partial) == once() == partial
    assert once.calls == 1


def test_refused_demo_releases(once, admin, monkeypatch):
    def refuse(*args):
        raise AppError("demo_limit_reached")

    monkeypatch.setattr(demo, "claim", refuse)
    assert code_of(once, caller=DEMO) == "demo_limit_reached"
    assert once.calls == 0
    assert admin.execute("select count(*) from ai_requests").fetchone() == (0,)


def test_replay_skips_demo_claim(once, monkeypatch):
    claims = []
    monkeypatch.setattr(demo, "claim", lambda *args: claims.append(args))
    once(caller=DEMO)
    once(caller=DEMO)
    assert len(claims) == 1


def test_concurrent_claim(db_url, admin):
    """Ten open connections claim at the same moment, for a new ID and for stale ones."""
    request_id = str(uuid4())
    barrier = Barrier(10)

    def state(conn):
        query = "select claim_ai_request('owner:x', 'extract', %s, 'h') ->> 'state'"
        with conn.transaction():
            conn.execute("set local role service_role")
            barrier.wait(10)
            return conn.execute(query, (request_id,)).fetchone()[0]

    connections = [psycopg.connect(db_url, autocommit=True) for _ in range(10)]
    try:
        with ThreadPoolExecutor(10) as pool:
            for _ in range(20):
                assert sorted(pool.map(state, connections)) == ["claimed"] + ["in_flight"] * 9
                age(admin, "151 seconds")
    finally:
        for conn in connections:
            conn.close()


def test_expiry(owner_db, admin):
    old, recent = str(uuid4()), str(uuid4())
    claim(owner_db, old)
    age(admin, "24 hours 1 second")
    claim(owner_db, recent)
    rows = admin.execute("select request_id::text from ai_requests").fetchall()
    assert rows == [(recent,)]
    age(admin, "23 hours")
    claim(owner_db, old)
    assert admin.execute("select count(*) from ai_requests").fetchone() == (2,)


@pytest.mark.parametrize(
    ("raised", "code"),
    [
        ("database_unavailable", "database_unavailable"),
        ("unauthenticated", "database_unavailable"),
        ("not_configured", "not_configured"),
    ],
)
def test_claim_failure(once, owner_db, monkeypatch, raised, code):
    def fail(*args, **kwargs):
        raise AppError(raised)

    monkeypatch.setattr(owner_db, "rpc", fail)
    assert code_of(once) == code
    assert once.calls == 0


@pytest.mark.parametrize("outcome", [READY, FAILED, AppError("timeout")])
def test_finish_failure_still_answers(once, owner_db, monkeypatch, caplog, outcome):
    rpc = owner_db.rpc

    def fail(fn, *args, **kwargs):
        if fn == "claim_ai_request":
            return rpc(fn, *args, **kwargs)
        raise AppError("database_unavailable", "private")

    monkeypatch.setattr(owner_db, "rpc", fail)
    if isinstance(outcome, AppError):
        assert code_of(once, outcome) == "timeout"
    else:
        assert once(outcome) == outcome
    assert "failed code=database_unavailable" in caplog.text
    assert "private" not in caplog.text


@pytest.fixture(params=["extract", "classify"])
def api(request):
    """(path, a valid body, other content for its item)"""
    if request.param == "extract":
        item, other = cover("a"), cover("a")
    else:
        item = {"id": "a", "title": "Dune", "author": "Frank Herbert", "publisher": ""}
        other = item | {"title": "Emma"}
    return f"/api/{request.param}", {"request_id": str(uuid4()), "items": [item]}, other


def test_api_replay(owner, demo, generate, api):
    path, body, _ = api
    for n, client in enumerate((owner, demo), 1):
        first, second = (client.post(path, json=body) for _ in range(2))
        assert first.status_code == second.status_code == 200
        assert first.json() == second.json()
        assert len(generate.calls) == n


def test_api_mismatch(owner, generate, api):
    path, body, other = api
    owner.post(path, json=body)
    response = owner.post(path, json=body | {"items": [other]})
    assert response.status_code == 422
    assert response.json()["request_id"] == body["request_id"]
    assert response.json()["error"]["code"] == "invalid_input"
    assert len(generate.calls) == 1


def test_api_in_flight(owner, admin, generate, api):
    path, body, _ = api
    owner.post(path, json=body)
    admin.execute("update ai_requests set reply = null")
    response = owner.post(path, json=body)
    assert response.status_code == 429
    error = response.json()["error"]
    assert (error["code"], error["retry_after_seconds"]) == ("rate_limited", 5)
    assert len(generate.calls) == 1


def test_api_failure_releases(owner, generate, api):
    path, body, _ = api
    generate.script = [AppError("rate_limited"), ModelReply("not json")]
    assert owner.post(path, json=body).status_code == 429
    assert owner.post(path, json=body).json()["items"][0]["status"] == "error"
    assert owner.post(path, json=body).json()["items"][0]["status"] == "ready"
    assert len(generate.calls) == 3


def test_api_concurrent(owner, generate, api):
    path, body, _ = api
    with ThreadPoolExecutor(8) as pool:
        replies = list(pool.map(lambda _: owner.post(path, json=body), range(8)))
    assert {r.status_code for r in replies} <= {200, 429}
    done = [r.json() for r in replies if r.status_code == 200]
    assert done and all(reply == done[0] for reply in done)
    assert len(generate.calls) == 1
