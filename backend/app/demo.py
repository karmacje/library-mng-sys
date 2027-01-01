"""Demo protection (BE-9)."""

from fastapi import Request

from app.config import Settings
from app.db import Db
from app.errors import AppError


def visitor_hash(request: Request, settings: Settings) -> str:
    if not settings.demo_ip_salt:
        raise AppError("not_configured")
    return "visitor"  # BE-9 replaces this.


def claim(db: Db, settings: Settings, request: Request, endpoint: str) -> None:
    """Counts one demo batch. Raises `demo_limit_reached` when a cap is reached."""
    visitor_hash(request, settings)  # BE-9 adds the caps.
