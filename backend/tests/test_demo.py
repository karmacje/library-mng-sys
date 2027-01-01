import base64
import io
import logging
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import psycopg
import pytest
from fastapi import Request
from PIL import Image

from app import demo
from app.errors import AppError
from tests import pg


@pytest.fixture
def demo_client(make_client):
    return make_client()


def visit(ip: str | None = "203.0.113.1", **headers: str) -> Request:
    sent = [(k.replace("_", "-").encode(), v.encode()) for k, v in headers.items()]
    return Request({"type": "http", "headers": sent, "client": (ip, 1) if ip else None})


def code(call, *args) -> str:
    try:
        call(*args)
    except AppError as error:
        return error.code
    return "ok"


@pytest.fixture(params=["extract", "classify"])
def endpoint(request):
    return request.param


def scan(client, endpoint, count=1, **changes):
    """Sends one batch to the real endpoint."""
    if endpoint == "extract":
        file = io.BytesIO()
        Image.new("RGB", (4, 6)).save(file, "PNG")
        content = {"mime_type": "image/png", "data": base64.b64encode(file.getvalue()).decode()}
    else:
        content = {"title": "Dune", "author": "", "publisher": ""}
    items = [{"id": f"b{n}"} | content for n in range(count)]
    body = {"request_id": str(uuid4()), "items": items} | changes
    return client.post(f"/api/{endpoint}", json=body)


def error_code(response) -> str:
    return response.json()["error"]["code"]


def counts(admin) -> dict[tuple[str, str], int]:
    """Today's (endpoint, visitor) counts."""
    rows = admin.execute(
        "select endpoint, visitor, count from demo_usage"
        " where day = (now() at time zone 'UTC')::date"
    )
    return {(endpoint, visitor): count for endpoint, visitor, count in rows}


def test_visitor_cap(admin, anon_db, settings):
    def claim(endpoint, ip="203.0.113.1"):
        return code(demo.claim, anon_db, settings, visit(ip), endpoint)

    assert [claim("extract") for _ in range(3)] == ["ok", "ok", "demo_limit_reached"]
    assert [claim("classify") for _ in range(3)] == ["ok", "ok", "demo_limit_reached"]
    assert claim("extract", "203.0.113.2") == "ok"
    assert counts(admin)["extract", ""] == 3
    assert counts(admin)["classify", ""] == 2

    with pytest.raises(AppError) as raised:
        demo.claim(anon_db, settings, visit(), "extract")
    now = datetime.now(UTC)
    midnight = datetime(now.year, now.month, now.day, tzinfo=UTC) + timedelta(days=1)
    assert raised.value.status == 429
    assert raised.value.retry_after == pytest.approx((midnight - now).total_seconds(), abs=10)


def test_total_cap_rollback(admin, anon_db, settings):
    regular = demo.visitor_hash(visit(), settings)
    demo.claim(anon_db, settings, visit(), "extract")
    for n in range(24):
        demo.claim(anon_db, settings, visit(f"198.51.100.{n}"), "extract")
    for request in (visit(), visit("203.0.113.9")):
        assert code(demo.claim, anon_db, settings, request, "extract") == "demo_limit_reached"
    after = counts(admin)
    assert after["extract", ""] == 25
    assert after["extract", regular] == 1
    assert after["extract", demo.visitor_hash(visit("203.0.113.9"), settings)] == 0
    assert code(demo.claim, anon_db, settings, visit(), "classify") == "ok"


def test_concurrent_claims(admin, anon_db, settings):
    # Old rows too: every claim wants to delete them.
    admin.execute(
        "insert into demo_usage select current_date - 30, 'extract', n::text, 1"
        " from generate_series(1, 200) n"
    )

    def results(ips):
        with ThreadPoolExecutor(20) as pool:
            return list(
                pool.map(lambda ip: code(demo.claim, anon_db, settings, visit(ip), "extract"), ips)
            )

    settings.demo_visitor_daily_cap, settings.demo_total_daily_cap = 3, 1000
    for n in range(10):  # A race does not show in every burst.
        one = results([f"203.0.113.{n}"] * 20)
        assert (one.count("ok"), one.count("demo_limit_reached")) == (3, 17)

    admin.execute("delete from demo_usage")
    settings.demo_total_daily_cap = 7
    many = results([f"198.51.100.{n % 5}" for n in range(20)])
    assert (many.count("ok"), many.count("demo_limit_reached")) == (7, 13)

    after = counts(admin)
    assert after.pop(("extract", "")) == 7
    assert sum(after.values()) == 7 and max(after.values()) <= 3


# At any hour, at least one of these zones has another date than UTC.
@pytest.mark.parametrize("zone", ["Pacific/Kiritimati", "Pacific/Pago_Pago"])
def test_new_day(admin, anon_db, settings, zone):
    admin.execute(f"alter database {admin.info.dbname} set timezone to '{zone}'")

    def claims(n):
        return [code(demo.claim, anon_db, settings, visit(), "extract") for _ in range(n)]

    settings.demo_total_daily_cap = 2
    assert claims(3) == ["ok", "ok", "demo_limit_reached"]
    admin.execute("update demo_usage set day = day - 1")
    assert claims(3) == ["ok", "ok", "demo_limit_reached"]
    assert admin.execute("select count(*) from demo_usage").fetchone() == (4,)

    # Kept for 7 days, then deleted: the older rows are now 8 days old, the newer ones 7.
    admin.execute("update demo_usage set day = day - 7")
    claims(1)
    days = "select (now() at time zone 'UTC')::date - day from demo_usage group by 1 order by 1"
    assert admin.execute(days).fetchall() == [(0,), (7,)]


def test_fail_closed(admin, anon_db, settings, demo_client, generate, endpoint):
    class Broken:
        def __init__(self, reply):
            self.reply = reply

        def rpc(self, fn, args=None, *, secret=False):
            if isinstance(self.reply, Exception):
                raise self.reply
            return self.reply

    limit = {"result": "visitor"}  # no retry_after
    for reply in (
        AppError("database_unavailable"),
        AppError("invalid_input"),
        TimeoutError(),
        None,
        [],
        "ok",
        {"result": "other", "retry_after": 1},
        limit,
    ):
        assert code(demo.claim, Broken(reply), settings, visit(), "extract") == (
            "database_unavailable"
        )
    # The server has no secret key: a setup problem, and still no demo.
    missing = Broken(AppError("not_configured"))
    assert code(demo.claim, missing, settings, visit(), "extract") == "not_configured"

    admin.execute("drop table demo_usage")
    assert code(demo.claim, anon_db, settings, visit(), "extract") == "database_unavailable"
    response = scan(demo_client, endpoint)
    assert (response.status_code, error_code(response)) == (503, "database_unavailable")
    assert generate.calls == []


def test_total_row_is_not_a_visitor(admin, anon_db):
    args = {"p_endpoint": "extract", "p_visitor": "", "p_visitor_cap": 2, "p_total_cap": 25}
    with pytest.raises(AppError) as raised:
        anon_db.rpc("claim_demo_usage", args, secret=True)
    assert isinstance(raised.value.__cause__, psycopg.errors.InvalidParameterValue)
    assert counts(admin) == {}


def test_client_ip(admin, anon_db, settings, monkeypatch, caplog):
    def name(*args, **headers):
        return demo.visitor_hash(visit(*args, **headers), settings)

    monkeypatch.delenv("VERCEL", raising=False)
    plain = name("203.0.113.1")
    forged = {"x_vercel_forwarded_for": "198.51.100.7", "x_forwarded_for": "198.51.100.7"}
    assert name("203.0.113.1", **forged) == plain
    assert name("203.0.113.2") != plain
    assert code(demo.visitor_hash, visit(None), settings) == "not_configured"

    monkeypatch.setenv("VERCEL", "1")
    assert name("10.0.0.1", x_vercel_forwarded_for="203.0.113.1, 10.0.0.9") == plain
    assert name("10.0.0.1", x_vercel_forwarded_for="203.0.113.2") != plain
    other = "198.51.100.7"
    assert name("10.0.0.1", x_vercel_forwarded_for="203.0.113.1", x_forwarded_for=other) == plain
    for headers in ({}, {"x_vercel_forwarded_for": " "}, {"x_forwarded_for": other}):
        assert code(demo.visitor_hash, visit("10.0.0.1", **headers), settings) == "not_configured"

    with caplog.at_level(logging.DEBUG):
        request = visit("10.0.0.1", x_vercel_forwarded_for="203.0.113.1")
        for _ in range(3):
            code(demo.claim, anon_db, settings, request, "extract")
    stored = str(admin.execute("select * from demo_usage").fetchall())
    assert plain in stored
    for ip in ("203.0.113.1", "10.0.0.1"):
        assert ip not in stored + caplog.text

    settings.demo_ip_salt = type(settings.demo_ip_salt)("another-salt")
    assert name("10.0.0.1", x_vercel_forwarded_for="203.0.113.1") != plain


def test_no_salt(admin, settings, demo_client, owner, generate, endpoint):
    settings.demo_ip_salt = None
    response = scan(demo_client, endpoint)
    assert (response.status_code, error_code(response)) == (503, "not_configured")
    assert counts(admin) == {}
    assert generate.calls == []
    assert scan(owner, endpoint).status_code == 200


def test_owner_has_no_cap(admin, owner, endpoint):
    assert [scan(owner, endpoint).status_code for _ in range(4)] == [200] * 4
    assert counts(admin) == {}


def test_limit_reply(demo_client, generate, endpoint):
    assert [scan(demo_client, endpoint).status_code for _ in range(2)] == [200, 200]
    sent = str(uuid4())
    response = scan(demo_client, endpoint, request_id=sent)
    error = response.json()["error"]
    assert response.status_code == 429
    assert response.json()["request_id"] == sent
    assert (error["code"], error["action"]) == ("demo_limit_reached", "come_back_tomorrow")
    assert 0 < error["retry_after_seconds"] <= 24 * 60 * 60
    assert len(generate.calls) == 2


def test_failed_ai_counts_once(admin, demo_client, generate, endpoint):
    generate.script = [AppError("internal_error")]
    assert scan(demo_client, endpoint).status_code == 500
    assert counts(admin)[endpoint, ""] == 1


def test_invalid_not_counted(admin, demo_client, generate, endpoint):
    assert error_code(scan(demo_client, endpoint, count=6)) == "batch_full"
    for changes in ({"items": []}, {"request_id": "no"}, {"demo": False}, {"items": [{"id": "a"}]}):
        assert error_code(scan(demo_client, endpoint, **changes)) == "invalid_input"
    assert demo_client.post(f"/api/{endpoint}", content=b"{").status_code == 422
    assert counts(admin) == {}
    assert generate.calls == []


def test_no_catalog_or_cache(admin, demo_client, monkeypatch, endpoint):
    used = []
    monkeypatch.setattr(pg.PgDb, "cache_get", lambda self, keys: used.append("get") or {})
    monkeypatch.setattr(pg.PgDb, "cache_put", lambda self, rows: used.append("put"))
    tables = ("books", "receipts", "history", "ai_result_cache")
    # Renamed, so reading one fails the request.
    for table in tables:
        admin.execute(f"alter table {table} rename to {table}_away")
    assert scan(demo_client, endpoint, count=5).status_code == 200
    assert used == []
    for table in tables:
        assert admin.execute(f"select count(*) from {table}_away").fetchone() == (0,)


def test_refusal_releases_request(admin, demo_client, endpoint):
    used = [str(uuid4()) for _ in range(3)]
    replies = [scan(demo_client, endpoint, request_id=sent) for sent in used]
    assert [r.status_code for r in replies] == [200, 200, 429]
    kept = admin.execute("select request_id::text from ai_requests").fetchall()
    assert {row[0] for row in kept} == set(used[:2])
    # The same batch works the next day.
    admin.execute("update demo_usage set day = day - 1")
    assert scan(demo_client, endpoint, request_id=used[2]).status_code == 200


def test_replay_not_counted(admin, demo_client, generate, endpoint):
    sent = str(uuid4())
    replies = [scan(demo_client, endpoint, request_id=sent) for _ in range(4)]
    assert [r.status_code for r in replies] == [200] * 4
    assert all(r.json() == replies[0].json() for r in replies)
    assert counts(admin)[endpoint, ""] == 1
    assert len(generate.calls) == 1


def test_one_ipv6_home_is_one_visitor(settings, monkeypatch):
    monkeypatch.delenv("VERCEL", raising=False)
    first, same_home, other_home = (
        demo.visitor_hash(visit(ip), settings)
        for ip in ("2001:db8:1:2::1", "2001:db8:1:2:aaaa::9", "2001:db8:1:3::1")
    )
    assert first == same_home != other_home
