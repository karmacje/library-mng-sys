"""Demo protection (BE-9)."""

import hashlib
import hmac
import ipaddress
import os

from fastapi import Request

from app.config import Settings
from app.db import Db
from app.errors import AppError


def visitor_hash(request: Request, settings: Settings) -> str:
    """A name for the visitor that does not reveal the IP. Never store or log the IP itself."""
    if os.environ.get("VERCEL"):
        # Vercel overwrites this header, so a visitor cannot choose the value.
        ip = request.headers.get("x-vercel-forwarded-for", "").partition(",")[0].strip()
    else:
        ip = request.client.host if request.client else ""
    if not settings.demo_ip_salt or not ip:
        raise AppError("not_configured")
    try:
        address = ipaddress.ip_address(ip)
        if address.version == 6:  # One home connection owns a whole /64.
            ip = str(ipaddress.ip_network((address, 64), strict=False))
    except ValueError:
        pass
    salt = settings.demo_ip_salt.get_secret_value()
    return hmac.new(salt.encode(), ip.encode(), hashlib.sha256).hexdigest()


def claim(db: Db, settings: Settings, request: Request, endpoint: str) -> None:
    """Counts one demo batch. Raises `demo_limit_reached` when a cap is reached."""
    args = {
        "p_endpoint": endpoint,
        "p_visitor": visitor_hash(request, settings),
        "p_visitor_cap": settings.demo_visitor_daily_cap,
        "p_total_cap": settings.demo_total_daily_cap,
    }
    try:
        reply = db.rpc("claim_demo_usage", args, secret=True)
    except Exception as error:
        if isinstance(error, AppError) and error.code == "not_configured":
            raise
        raise AppError("database_unavailable") from None
    match reply:
        case {"result": "ok"}:
            return
        case {"result": "visitor" | "total", "retry_after": int(seconds)}:
            raise AppError("demo_limit_reached", retry_after=seconds)
        case _:  # Without a readable counter the demo is off.
            raise AppError("database_unavailable")
