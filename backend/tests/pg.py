"""A real local PostgreSQL that looks like Supabase, and `PgDb`, the Db that talks to it."""

import json
import logging
import os
import tempfile
from functools import cache
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import psycopg
from psycopg import sql
from psycopg.conninfo import make_conninfo
from psycopg.types.json import Jsonb

from app.db import map_error
from app.errors import AppError

MIGRATIONS = Path(__file__).parents[2] / "supabase" / "migrations"
LIBRARY = "00000000-0000-4000-8000-000000000001"
OWNER = "00000000-0000-4000-8000-0000000000a1"
STRANGER = "00000000-0000-4000-8000-0000000000a2"
OWNER_TOKEN, STRANGER_TOKEN = "owner-token", "stranger-token"
CLAIMS = {
    OWNER_TOKEN: {"sub": OWNER, "role": "authenticated"},
    STRANGER_TOKEN: {"sub": STRANGER, "role": "authenticated"},
}


def verify(token: str) -> dict[str, Any]:
    """Stands in for the Supabase token check."""
    if token not in CLAIMS:
        raise AppError("unauthenticated")
    return CLAIMS[token]


@cache
def server_url() -> str:
    """TEST_DATABASE_URL (a superuser) when set, else a throwaway server."""
    if url := os.environ.get("TEST_DATABASE_URL"):
        return url
    import pixeltable_pgserver

    logging.getLogger("pixeltable_pgserver").setLevel(logging.WARNING)
    url = pixeltable_pgserver.get_server(tempfile.mkdtemp(), cleanup_mode="delete").get_uri()
    with psycopg.connect(url, autocommit=True) as conn:  # Throwaway data need not survive a crash.
        conn.execute("alter system set fsync = off")
        conn.execute("select pg_reload_conf()")
    return url


def _create(name: str, template: str) -> str:
    with psycopg.connect(server_url(), autocommit=True) as conn:
        conn.execute(
            sql.SQL("create database {} template {} strategy file_copy").format(
                sql.Identifier(name), sql.Identifier(template)
            )
        )
    return make_conninfo(server_url(), dbname=name)


@cache
def _template() -> str:
    name = f"t_{uuid4().hex}"
    with psycopg.connect(_create(name, "template1"), autocommit=True) as conn:
        conn.execute((Path(__file__).parent / "bootstrap.sql").read_text("utf-8"))
        for file in sorted(MIGRATIONS.glob("*.sql")):
            conn.execute(file.read_text("utf-8"))
        for user in (OWNER, STRANGER):
            conn.execute("insert into auth.users values (%s, %s)", (user, f"{user}@example.test"))
        conn.execute("insert into public.library_members values (%s, %s)", (LIBRARY, OWNER))
    return name


def new_database() -> str:
    return _create(f"d_{uuid4().hex}", _template())


def drop_database(url: str) -> None:
    name = psycopg.conninfo.conninfo_to_dict(url)["dbname"]
    with psycopg.connect(server_url(), autocommit=True) as conn:
        conn.execute(sql.SQL("drop database {} with (force)").format(sql.Identifier(name)))


class PgDb:
    """Same interface as SupabaseDb: same SQL functions, same roles."""

    def __init__(self, url: str, token: str | None) -> None:
        self.url, self.token = url, token

    def _run(self, query: str, args: dict[str, Any], secret: bool = False) -> list[tuple]:
        role = "service_role" if secret else "authenticated" if self.token else "anon"
        claims = json.dumps(CLAIMS.get(self.token, {}))
        try:
            with psycopg.connect(self.url) as conn:
                conn.execute(f"set local role {role}")
                conn.execute("select set_config('request.jwt.claims', %s, true)", (claims,))
                cursor = conn.execute(query, args)
                return cursor.fetchall() if cursor.description else []
        except psycopg.Error as error:
            raise map_error(error.sqlstate, error.diag.message_detail) from error

    def rpc(self, fn: str, args: dict[str, Any] | None = None, *, secret: bool = False) -> Any:
        args = args or {}
        named = ", ".join(f"{key} => %({key})s" for key in args)
        values = {k: Jsonb(v) if isinstance(v, dict | list) else v for k, v in args.items()}
        result = self._run(f"select public.{fn}({named})", values, secret)[0][0]
        # psycopg gives '' for void.
        return str(result) if isinstance(result, UUID) else None if result == "" else result

    def cache_get(self, keys: list[str]) -> dict[str, dict]:
        return dict(
            self._run(
                "select key, result from public.ai_result_cache"
                " where key = any(%(keys)s) and expires_at > now()",
                {"keys": keys},
            )
        )

    def cache_put(self, rows: dict[str, dict]) -> None:
        self._run("delete from public.ai_result_cache where expires_at < now()", {})
        for key, result in rows.items():
            self._run(
                "insert into public.ai_result_cache (key, result) values (%(key)s, %(result)s)"
                " on conflict (library_id, key) do update"
                " set result = excluded.result, expires_at = excluded.expires_at",
                {"key": key, "result": Jsonb(result)},
            )
