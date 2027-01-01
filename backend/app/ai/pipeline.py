"""One recovery per AI request, and the checks on the model's reply (BE-4)."""

import json
from collections import Counter
from collections.abc import Callable
from typing import Any

from app.ai.gemini import ModelError, ModelReply, map_error
from app.errors import AppError

Rows = dict[str, dict[str, Any]]
Usage = dict[str, int]

_REFUSED = {
    "SAFETY",
    "PROHIBITED_CONTENT",
    "BLOCKLIST",
    "SPII",
    "RECITATION",
    "IMAGE_SAFETY",
    "IMAGE_PROHIBITED_CONTENT",
}


def run(
    items: list[Any],
    call: Callable[[list[Any]], ModelReply],
    parse: Callable[[dict[str, Any]], dict[str, Any]],
) -> tuple[Rows, Usage]:
    """Every item ID once, with its result or `{"error": "<code>"}`, and the summed usage.

    `items` have an `id`. `call` asks the model about the items it is given. `parse` turns one
    raw row, `id` included, into the result without `id`, or raises `ValueError`.
    Raises `AppError` when the whole request failed.
    """
    usage = {"input_tokens": 0, "output_tokens": 0}

    def ask(part: list[Any]) -> ModelReply:
        try:
            reply = call(part)
        except AppError:
            raise
        except Exception as error:
            raise map_error(error) from None
        usage["input_tokens"] += reply.input_tokens
        usage["output_tokens"] += reply.output_tokens
        return reply

    try:
        reply = ask(items)
    except ModelError as error:
        if not error.retry:
            raise
        return _read(items, ask(items), parse), usage

    if reply.blocked or reply.finish_reason != "MAX_TOKENS" or len(items) == 1:
        return _read(items, reply, parse), usage

    middle = (len(items) + 1) // 2
    rows: Rows = {}
    errors: list[AppError] = []
    for half in (items[:middle], items[middle:]):
        try:
            if errors and errors[0].status == 429:
                raise errors[0]  # another call would be refused too
            rows |= _read(half, ask(half), parse)
        except AppError as error:
            errors.append(error)
            rows |= _all(half, error.code)
    if len(errors) == 2:
        raise errors[0]
    return rows, usage


def _all(items: list[Any], code: str) -> Rows:
    return {item.id: {"error": code} for item in items}


def _read(items: list[Any], reply: ModelReply, parse: Callable) -> Rows:
    if reply.blocked or reply.finish_reason in _REFUSED:
        return _all(items, "refused")
    if reply.finish_reason != "STOP":
        return _all(items, "invalid_model_reply")
    try:
        found = json.loads(reply.text)["items"]
    except ValueError, TypeError, KeyError, RecursionError:
        found = None
    if not isinstance(found, list):
        return _all(items, "invalid_model_reply")

    sent = [row for row in found if isinstance(row, dict) and isinstance(row.get("id"), str)]
    seen = Counter(row["id"] for row in sent)
    rows = _all(items, "invalid_model_reply")
    for row in sent:
        if row["id"] in rows and seen[row["id"]] == 1:
            try:
                rows[row["id"]] = parse(row)
            except ValueError:
                pass
    return rows
