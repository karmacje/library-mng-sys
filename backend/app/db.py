import json
from datetime import UTC, datetime, timedelta
from functools import cached_property
from typing import Annotated, Any, Protocol

import httpx
from fastapi import Depends, Request
from postgrest.exceptions import APIError
from supabase import Client, SupabaseException, create_client
from supabase.lib.client_options import SyncClientOptions

from app.config import Settings, get_settings
from app.errors import AppError

_CODES = {
    "LK002": "not_found",
    "LK003": "genre_in_use",
    "LK004": "invalid_input",
    "23505": "invalid_input",
    "23514": "invalid_input",
    "22023": "invalid_input",
    "22P02": "invalid_input",
    "PGRST301": "unauthenticated",
    "PGRST303": "unauthenticated",
}


class Db(Protocol):
    def rpc(self, fn: str, args: dict[str, Any] | None = None, *, secret: bool = False) -> Any: ...

    def cache_get(self, keys: list[str]) -> dict[str, dict]: ...

    def cache_put(self, rows: dict[str, dict]) -> None: ...


def map_error(code: str | None, detail: str | None = None) -> AppError:
    """The database's own text never leaves here, except the list of duplicates."""
    if code == "LK001":
        return AppError("duplicate", items=json.loads(detail or "[]"))
    if code == "42501":
        return AppError("unauthenticated", "This account is not the owner.", status=403)
    if code == "LK005":
        return AppError("invalid_input", "This import was removed. Choose the file again.")
    return AppError(_CODES.get(str(code), "database_unavailable"))


def bearer_token(request: Request) -> str | None:
    """The token as sent, unchecked. `app.auth.get_caller` decides whether it is valid."""
    scheme, _, token = request.headers.get("authorization", "").partition(" ")
    return token.strip() or None if scheme.lower() == "bearer" else None


class SupabaseDb:
    def __init__(self, settings: Settings, token: str | None) -> None:
        if not settings.supabase_url or not settings.supabase_publishable_key:
            raise AppError("not_configured", "The database is not set up.")
        self._settings = settings
        self._token = token

    def _client(self, key: str, token: str | None = None) -> Client:
        options = SyncClientOptions(
            headers={"Authorization": f"Bearer {token}"} if token else {},
            persist_session=False,
            auto_refresh_token=False,
            postgrest_client_timeout=10,
            postgrest_client_retry=False,
        )
        try:
            return create_client(self._settings.supabase_url, key, options)
        except SupabaseException:
            raise AppError("not_configured", "The database is not set up.") from None

    @cached_property
    def _caller(self) -> Client:
        return self._client(self._settings.supabase_publishable_key.get_secret_value(), self._token)

    @cached_property
    def _secret(self) -> Client:
        if not self._settings.supabase_secret_key:
            raise AppError("not_configured", "The database is not set up.")
        return self._client(self._settings.supabase_secret_key.get_secret_value())

    @staticmethod
    def _run(query) -> Any:
        try:
            return query.execute().data
        except APIError as error:
            raise map_error(error.code, error.details) from None
        except httpx.HTTPError, OSError:
            raise AppError("database_unavailable") from None

    def rpc(self, fn: str, args: dict[str, Any] | None = None, *, secret: bool = False) -> Any:
        """`secret` is only for `claim_demo_usage` and the `ai_request` functions."""
        return self._run((self._secret if secret else self._caller).rpc(fn, args or {}))

    def cache_get(self, keys: list[str]) -> dict[str, dict]:
        table = self._caller.table("ai_result_cache")
        now = datetime.now(UTC).isoformat()
        rows = self._run(table.select("key,result").in_("key", keys).gt("expires_at", now))
        return {row["key"]: row["result"] for row in rows}

    def cache_put(self, rows: dict[str, dict]) -> None:
        table = self._caller.table("ai_result_cache")
        now = datetime.now(UTC)
        expires = (now + timedelta(days=30)).isoformat()
        self._run(table.delete().lt("expires_at", now.isoformat()))
        self._run(
            table.upsert(
                [{"key": k, "result": v, "expires_at": expires} for k, v in rows.items()],
                on_conflict="library_id,key",
            )
        )


def get_db(request: Request, settings: Annotated[Settings, Depends(get_settings)]) -> Db:
    return SupabaseDb(settings, bearer_token(request))
