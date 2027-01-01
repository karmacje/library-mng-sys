import logging
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta

import psycopg
import pytest
from fastapi import Request

from app import demo
from app.errors import AppError


def visit(ip: str | None = "203.0.113.1", **headers: str) -> Request:
    sent = [(k.replace("_", "-").encode(), v.encode()) for k, v in headers.items()]
    return Request({"type": "http", "headers": sent, "client": (ip, 1) if ip else None})


def code(call, *args) -> str:
    try:
        call(*args)
    except AppError as error:
        return error.code
    return "ok"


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
    settings.demo_visitor_daily_cap, settings.demo_total_daily_cap = 3, 10

    def results(ips):
        with ThreadPoolExecutor(20) as pool:
            return list(
                pool.map(lambda ip: code(demo.claim, anon_db, settings, visit(ip), "extract"), ips)
            )

    one = results(["203.0.113.1"] * 20)
    assert (one.count("ok"), one.count("demo_limit_reached")) == (3, 17)
    many = results([f"198.51.100.{n % 5}" for n in range(20)])
    assert (many.count("ok"), many.count("demo_limit_reached")) == (7, 13)

    after = counts(admin)
    assert after.pop(("extract", "")) == 10
    assert sum(after.values()) == 10 and max(after.values()) <= 3


def test_new_day(admin, anon_db, settings):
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


def test_fail_closed(admin, anon_db, settings):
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


def test_no_salt(admin, anon_db, settings):
    settings.demo_ip_salt = None
    assert code(demo.claim, anon_db, settings, visit(), "extract") == "not_configured"
    assert counts(admin) == {}
