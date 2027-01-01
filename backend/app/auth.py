from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import Depends, Request

from app.db import Db, bearer_token, get_db
from app.errors import AppError

Verifier = Callable[[str], dict[str, Any]]


@dataclass(frozen=True)
class Caller:
    role: Literal["owner", "demo"]
    user_id: str | None = None
    token: str | None = field(default=None, repr=False)


def get_token_verifier() -> Verifier:
    """Token to claims. Raises `unauthenticated` for a bad token."""

    def verify(token: str) -> dict[str, Any]:
        raise AppError("not_configured")  # BE-2 puts the real Supabase check here.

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
    if not db.rpc("my_library"):
        raise AppError("unauthenticated", "This account is not the owner.", status=403)
    return Caller("owner", user_id, token)


def require_owner(caller: Annotated[Caller, Depends(get_caller)]) -> Caller:
    if caller.role != "owner":
        raise AppError("unauthenticated")
    return caller
