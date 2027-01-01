"""Repeated requests and the AI result cache (BE-10)."""

import hashlib
import json
import logging
from collections.abc import Callable
from typing import Any

from fastapi import Request

from app import demo
from app.auth import Caller
from app.config import Settings
from app.db import Db
from app.errors import AppError

Rows = dict[str, dict[str, Any]]  # item id -> item result without its id
Usage = dict[str, int]  # input_tokens, output_tokens

log = logging.getLogger("app")


def _sha256(value: Any) -> str:
    text = json.dumps(value, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(text.encode()).hexdigest()


def _optional[T](what: str, call: Callable[[], T]) -> T | None:
    """For steps that must never cost the user their result: a failure is only logged."""
    try:
        return call()
    except Exception as error:
        code = error.code if isinstance(error, AppError) else type(error).__name__
        log.warning("%s failed code=%s", what, code)
        return None


def once(
    db: Db,
    settings: Settings,
    request: Request,
    caller: Caller,
    endpoint: str,
    body: dict[str, Any],
    work: Callable[[], dict[str, Any]],
) -> dict[str, Any]:
    """Runs `work` once per request_id and returns its reply; a repeat gets the stored reply.

    `endpoint` is "extract" or "classify". `body` is the validated request
    (`model_dump(mode="json")`), including `request_id`.
    """
    is_demo = caller.role == "demo"
    name = f"demo:{demo.visitor_hash(request, settings)}" if is_demo else f"owner:{caller.user_id}"
    key = {"p_caller": name, "p_endpoint": endpoint, "p_request_id": body["request_id"]}
    payload = {k: v for k, v in body.items() if k != "request_id"}
    try:
        claim = db.rpc("claim_ai_request", {**key, "p_hash": _sha256(payload)}, secret=True)
    except AppError as error:
        if error.code == "not_configured":
            raise
        # This call uses the backend's own key, so no failure is about the caller's sign-in.
        raise AppError("database_unavailable") from None

    if claim["state"] == "done":
        return claim["reply"]
    if claim["state"] == "mismatch":
        raise AppError("invalid_input", "request_id: was already used for a different request")
    if claim["state"] == "in_flight":
        raise AppError("rate_limited", retry_after=5)

    key["p_token"] = claim["token"]

    def release() -> None:
        _optional("release", lambda: db.rpc("release_ai_request", key, secret=True))

    try:
        if is_demo:
            demo.claim(db, settings, request, endpoint)
        reply = work()
    except Exception:
        release()
        raise
    if all(item["status"] == "error" for item in reply["items"]):
        release()
    else:
        done = {**key, "p_reply": reply}
        _optional("complete", lambda: db.rpc("complete_ai_request", done, secret=True))
    return reply


def with_cache(
    db: Db,
    settings: Settings,
    caller: Caller,
    *,
    kind: str,
    prompt_version: str,
    taxonomy: dict[str, Any] | None,
    inputs: dict[str, list[str]],
    skip_cache: bool,
    run: Callable[[list[str]], tuple[Rows, Usage]],
) -> tuple[Rows, Usage]:
    """Answers items from the owner's cache and calls `run` with the IDs that missed.

    `inputs` maps each item ID to what identifies its content: extract
    [mime_type, sha256 of the image], classify [title, author, publisher].
    """
    if caller.role != "owner":
        return run(list(inputs))

    genres = _sha256(taxonomy) if taxonomy is not None else ""
    version = [kind, settings.gemini_model, prompt_version, genres]
    keys = {item_id: _sha256([*version, value]) for item_id, value in inputs.items()}
    cached: Rows = {}
    if not skip_cache:
        cached = _optional("cache read", lambda: db.cache_get(list(keys.values()))) or {}
    rows = {item_id: cached[key] for item_id, key in keys.items() if key in cached}
    misses = [item_id for item_id in inputs if item_id not in rows]
    if not misses:
        return rows, {"input_tokens": 0, "output_tokens": 0}

    fresh, usage = run(misses)
    good = {
        keys[item_id]: row
        for item_id, row in fresh.items()
        if row.get("status") in ("ready", "needs_attention")
    }
    if good:
        _optional("cache write", lambda: db.cache_put(good))
    return rows | fresh, usage
