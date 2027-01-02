import json
import logging
import time
import traceback
from uuid import UUID, uuid4

from starlette.responses import JSONResponse

from app.errors import AppError

MAX_BODY_BYTES = 4 * 1024 * 1024
MAX_JSON_FIELDS = 1000  # The largest real request, 30 books to save, has about 210.
log = logging.getLogger("app")


def _request_id(body: bytes) -> str:
    """Also refuses a body with absurdly many fields: each unknown one costs a whole error."""
    fields = 0

    def count(pairs: list[tuple]) -> dict:
        nonlocal fields
        fields += len(pairs)
        if fields > MAX_JSON_FIELDS:
            raise AppError("invalid_input", "The request has too many fields.")
        return dict(pairs)

    try:
        return str(UUID(json.loads(body, object_pairs_hook=count)["request_id"]))
    except ValueError, TypeError, KeyError, AttributeError, RecursionError:
        return str(uuid4())


async def _read_body(headers: dict[bytes, bytes], receive) -> bytes | None:
    """The whole body, or None when the client left. Raises `too_large`."""
    declared = headers.get(b"content-length", b"")
    if declared.isdigit() and int(declared) > MAX_BODY_BYTES:
        raise AppError("too_large")
    body = bytearray()
    while True:
        message = await receive()
        if message["type"] == "http.disconnect":
            return None
        body += message.get("body", b"")
        if len(body) > MAX_BODY_BYTES:
            raise AppError("too_large")
        if not message.get("more_body"):
            return bytes(body)


class RequestMiddleware:
    """Body limit, request ID, one log line, and the last catch for any exception."""

    def __init__(self, app) -> None:
        self.app = app

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] != "http":
            return await self.app(scope, receive, send)

        started = time.monotonic()
        state = scope.setdefault("state", {})
        state["request_id"] = str(uuid4())
        status = None
        replayed = False

        async def replay():
            nonlocal replayed
            if replayed:
                return await receive()
            replayed = True
            return {"type": "http.request", "body": body, "more_body": False}

        async def watch(message) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
            await send(message)

        async def fail(error: AppError) -> None:
            state["error_code"] = error.code
            if status is None:
                reply = JSONResponse(error.envelope(state["request_id"]), error.status)
                await reply(scope, receive, watch)

        try:
            headers = dict(scope["headers"])
            body = await _read_body(headers, receive)
            if body is None:
                return
            # An Excel file, after a line with more fields than any other request may have.
            if body and headers.get(b"content-type") != b"application/octet-stream":
                state["request_id"] = _request_id(body)
            await self.app(scope, replay, watch)
        except AppError as error:
            await fail(error)
        except Exception as error:
            # Class and frames only: the text may hold user data or secrets.
            frames = [f"{f.filename}:{f.lineno}" for f in traceback.extract_tb(error.__traceback__)]
            log.error(
                "unhandled request_id=%s type=%s at=%s",
                state["request_id"],
                type(error).__name__,
                " ".join(frames[-5:]),
            )
            await fail(AppError("internal_error"))
        finally:
            usage = state.get("usage") or {}
            log.info(
                "request_id=%s method=%s route=%s status=%s code=%s ms=%d in=%s out=%s",
                state["request_id"],
                scope["method"],
                getattr(scope.get("route"), "path", "-"),
                status,
                state.get("error_code", "-"),
                (time.monotonic() - started) * 1000,
                usage.get("input_tokens", 0),
                usage.get("output_tokens", 0),
            )
