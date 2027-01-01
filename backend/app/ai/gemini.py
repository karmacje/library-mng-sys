"""The one place that calls Gemini (BE-4)."""

import json
import logging
import re
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from typing import Annotated, Any

import httpx2
from fastapi import Depends
from google import genai
from google.genai import errors, types

from app.config import Settings, get_settings
from app.errors import AppError

GEMINI_TIMEOUT_MS = 30_000
log = logging.getLogger("app")


@dataclass(frozen=True)
class ModelReply:
    text: str
    finish_reason: str = "STOP"
    blocked: bool = False
    input_tokens: int = 0
    output_tokens: int = 0


Generate = Callable[..., ModelReply]


class ModelError(AppError):
    """A failed call. `retry`: the same call may be sent once more."""

    def __init__(self, code: str, retry_after: float | None = None, *, retry: bool = False) -> None:
        super().__init__(code, retry_after=retry_after)
        self.retry = retry


@lru_cache(maxsize=1)
def _client(api_key: str) -> genai.Client:
    return genai.Client(
        api_key=api_key,
        vertexai=False,
        http_options=types.HttpOptions(
            api_version="v1beta",
            timeout=GEMINI_TIMEOUT_MS,
            retry_options=types.HttpRetryOptions(attempts=1),
        ),
    )


def get_generate(settings: Annotated[Settings, Depends(get_settings)]) -> Generate:
    def generate(
        contents: list[Any], *, schema: dict, system: str, max_tokens: int, images: bool
    ) -> ModelReply:
        """`contents`: strings and `google.genai.types.Part` images, in order.

        Raises the SDK's own errors: `pipeline.run` passes them to `map_error`.
        """
        if not settings.gemini_api_key or not re.fullmatch(r"[a-z0-9.-]+", settings.gemini_model):
            raise AppError("not_configured")
        config = types.GenerateContentConfig(
            system_instruction=system,
            response_mime_type="application/json",
            response_json_schema=schema,
            max_output_tokens=max_tokens,
            thinking_config=types.ThinkingConfig(thinking_level=types.ThinkingLevel.MINIMAL),
            media_resolution=types.MediaResolution.MEDIA_RESOLUTION_MEDIUM if images else None,
        )
        # Keep the client in a variable: simultaneous first calls each make one, and an
        # unreferenced client closes its connection before the request is sent.
        client = _client(settings.gemini_api_key.get_secret_value())
        reply = client.models.generate_content(
            model=settings.gemini_model, contents=contents, config=config
        )
        finish = reply.candidates[0].finish_reason if reply.candidates else None
        usage = reply.usage_metadata or types.GenerateContentResponseUsageMetadata()
        return ModelReply(
            text=reply.text or "",
            finish_reason=finish.value if finish else "",
            blocked=bool(reply.prompt_feedback and reply.prompt_feedback.block_reason),
            input_tokens=usage.prompt_token_count or 0,
            # Thinking is billed, and counts against the cap, like any other output.
            output_tokens=(usage.candidates_token_count or 0) + (usage.thoughts_token_count or 0),
        )

    return generate


def map_error(error: Exception) -> ModelError:
    """The SDK's text, details and traceback stop here: they may hold the key or book text."""
    mapped = _map(error)
    log.warning(
        "ai_error type=%s status=%s code=%s",
        type(error).__name__,
        getattr(error, "code", "-") if isinstance(error, errors.APIError) else "-",
        mapped.code,
    )
    return mapped


def _map(error: Exception) -> ModelError:
    if isinstance(error, httpx2.TimeoutException):
        return ModelError("timeout", retry=True)
    if isinstance(error, httpx2.TransportError):
        return ModelError("ai_unavailable")
    if isinstance(error, errors.ServerError):
        return ModelError("timeout" if error.code == 504 else "ai_unavailable", retry=True)
    if not isinstance(error, errors.ClientError):
        return ModelError("internal_error")

    # Searched as text, because any part of the structure may be missing.
    details = json.dumps(error.details, default=str)
    if error.code == 429:
        if re.search(r'"quotaId": "[^"]*PerDay', details):
            return ModelError("quota_exhausted", _seconds_to_reset())
        delay = re.search(r'"retryDelay": "(\d+(?:\.\d+)?)s"', details)
        return ModelError("rate_limited", min(max(float(delay[1]), 1), 86400) if delay else 60)
    if error.code in (401, 403) or (error.code == 400 and '"reason": "API_KEY_INVALID"' in details):
        return ModelError("auth_rejected")
    return ModelError("not_configured" if error.code == 404 else "internal_error")


def _seconds_to_reset() -> float:
    """Daily quotas reset at midnight Pacific; UTC-8 is at most one hour late."""
    now = datetime.now(timezone(timedelta(hours=-8)))
    midnight = (now + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
    return (midnight - now).total_seconds()
