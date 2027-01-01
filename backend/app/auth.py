from collections.abc import Callable
from dataclasses import dataclass, field
from functools import lru_cache
from threading import Lock
from typing import Annotated, Any, Literal
from uuid import UUID

import httpx
from fastapi import Depends, Request
from jwt import PyJWTError
from supabase import Client, SupabaseException, create_client
from supabase.lib.client_options import SyncClientOptions
from supabase_auth.errors import AuthError, AuthRetryableError

from app.config import Settings, get_settings
from app.db import Db, bearer_token, get_db
from app.errors import AppError

Verifier = Callable[[str], dict[str, Any]]


@dataclass(frozen=True)
class Caller:
    role: Literal["owner", "demo"]
    user_id: str | None = None
    token: str | None = field(default=None, repr=False)


_client_lock = Lock()  # lru_cache alone lets simultaneous first calls each build one


@lru_cache(maxsize=1)
def _auth_client(url: str, key: str) -> Client:
    """One per process: it caches Supabase's public keys. It never holds a session."""
    return create_client(
        url, key, SyncClientOptions(persist_session=False, auto_refresh_token=False)
    )


def get_token_verifier(settings: Annotated[Settings, Depends(get_settings)]) -> Verifier:
    """Token to claims. Raises `unauthenticated` for a bad token."""

    def verify(token: str) -> dict[str, Any]:
        if not settings.supabase_url or not settings.supabase_publishable_key:
            raise AppError("not_configured", "Sign-in is not set up.")
        try:
            with _client_lock:
                client = _auth_client(
                    settings.supabase_url, settings.supabase_publishable_key.get_secret_value()
                )
        except SupabaseException, ValueError:
            raise AppError("not_configured", "Sign-in is not set up.") from None
        try:
            return client.auth.get_claims(token)["claims"]
        except AuthRetryableError, httpx.HTTPError, OSError:
            raise AppError("database_unavailable") from None
        except (AuthError, ValueError, PyJWTError) as error:
            # The library keeps Supabase's HTTP error, if there was one, as the cause.
            cause = error.__cause__
            if isinstance(cause, httpx.HTTPStatusError) and cause.response.status_code >= 500:
                raise AppError("database_unavailable") from None
            raise AppError("unauthenticated") from None

    return verify


def get_caller(
    request: Request,
    verify: Annotated[Verifier, Depends(get_token_verifier)],
    db: Annotated[Db, Depends(get_db)],
) -> Caller:
    if "authorization" not in request.headers:
        return Caller("demo")
    token = bearer_token(request)
    if not token:
        raise AppError("unauthenticated")
    claims = verify(token)
    try:
        user_id = str(UUID(claims["sub"]))
    except KeyError, ValueError, TypeError, AttributeError:
        raise AppError("unauthenticated") from None
    if claims.get("role") != "authenticated":
        raise AppError("unauthenticated")
    library = db.rpc("my_library")
    if not library:
        raise AppError("unauthenticated", "This account is not the owner.", status=403)
    try:
        UUID(library)
    except ValueError, TypeError, AttributeError:
        # Such as an error page sent with status 200, which the client returns as text.
        raise AppError("database_unavailable") from None
    return Caller("owner", user_id, token)


def require_owner(caller: Annotated[Caller, Depends(get_caller)]) -> Caller:
    if caller.role != "owner":
        raise AppError("unauthenticated")
    return caller
