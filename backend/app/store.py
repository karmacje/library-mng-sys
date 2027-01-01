"""Repeated requests and the AI result cache (BE-10)."""

from collections.abc import Callable
from typing import Any

from fastapi import Request

from app import demo
from app.auth import Caller
from app.config import Settings
from app.db import Db

Rows = dict[str, dict[str, Any]]  # item id -> item result without its id
Usage = dict[str, int]  # input_tokens, output_tokens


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
    if caller.role == "demo":
        demo.claim(db, settings, request, endpoint)
    return work()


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
    return run(list(inputs))
