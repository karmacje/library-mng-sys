"""BE-4"""

import base64
import hashlib
import io
from dataclasses import dataclass
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, Request
from google.genai import types
from PIL import Image
from pydantic import AfterValidator, Field, StrictBool

from app import store
from app.ai import pipeline
from app.ai.extract_prompt import (
    EXTRACT_PROMPT_VERSION,
    EXTRACT_SCHEMA,
    EXTRACT_SYSTEM,
    CoverRow,
)
from app.ai.gemini import Generate, ModelReply, get_generate
from app.auth import Caller, get_caller
from app.config import Settings, get_settings
from app.db import Db, get_db
from app.errors import AppError
from app.schemas import ItemId, Model

router = APIRouter(prefix="/api")

DEMO_ITEMS = 5
MAX_COVER_BYTES = 600 * 1024
MAX_COVER_SIDE = 4096
# Pillow decodes the whole image once per scan. Real photos have 1 to 10.
MAX_JPEG_SCANS = 30
LOW_CONFIDENCE = 0.75
# MPO is a JPEG with more pictures after it, as some phones make.
FORMATS = {"image/jpeg": ("JPEG", "MPO"), "image/png": ("PNG",), "image/webp": ("WEBP",)}


class CoverIn(Model):
    id: ItemId
    mime_type: str
    data: str = Field(repr=False)


def _unique_ids(items: list[CoverIn]) -> list[CoverIn]:
    if len({item.id for item in items}) < len(items):
        raise ValueError("each id must be unique")
    return items


class ExtractIn(Model):
    request_id: UUID
    skip_cache: StrictBool = False
    items: Annotated[list[CoverIn], Field(min_length=1, max_length=6), AfterValidator(_unique_ids)]


@dataclass(frozen=True)
class Cover:
    id: str
    mime_type: str
    image: bytes


@router.post("/extract")
def extract(
    request: Request,
    payload: ExtractIn,
    caller: Annotated[Caller, Depends(get_caller)],
    db: Annotated[Db, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
    generate: Annotated[Generate, Depends(get_generate)],
) -> dict[str, Any]:
    if caller.role == "demo" and len(payload.items) > DEMO_ITEMS:
        raise AppError("batch_full")
    covers = _usable_covers(payload.items)

    def call(part: list[Cover]) -> ModelReply:
        contents: list[Any] = []
        for cover in part:
            contents.append(f"Cover ID: {cover.id}")
            contents.append(types.Part.from_bytes(data=cover.image, mime_type=cover.mime_type))
        return generate(
            contents,
            schema=EXTRACT_SCHEMA,
            system=EXTRACT_SYSTEM,
            max_tokens=min(max(300 * len(part), 1024), 4096),
            images=True,
        )

    def work() -> dict[str, Any]:
        rows, usage = store.with_cache(
            db,
            settings,
            caller,
            kind="extract",
            prompt_version=EXTRACT_PROMPT_VERSION,
            taxonomy=None,
            inputs={
                c.id: [c.mime_type, hashlib.sha256(c.image).hexdigest()] for c in covers.values()
            },
            skip_cache=payload.skip_cache,
            run=lambda ids: pipeline.run([covers[i] for i in ids], call, _result),
        )
        request.state.usage = usage
        return _reply(payload, rows, usage)

    if not covers:
        return _reply(payload, {}, {"input_tokens": 0, "output_tokens": 0})
    body = payload.model_dump(mode="json")
    return store.once(db, settings, request, caller, "extract", body, work)


def _usable_covers(items: list[CoverIn]) -> dict[str, Cover]:
    """The covers that can be sent to the AI. Raises `too_large` for the whole request."""
    decoded = []
    for item in items:
        try:
            image = base64.b64decode(item.data, validate=True)
        except ValueError:
            continue
        if len(image) > MAX_COVER_BYTES:
            raise AppError("too_large")
        decoded.append(Cover(item.id, item.mime_type, image))
    return {cover.id: cover for cover in decoded if _is_image(cover)}


def _is_image(cover: Cover) -> bool:
    formats = FORMATS.get(cover.mime_type)
    if not formats:
        return False
    if cover.mime_type == "image/jpeg" and cover.image.count(b"\xff\xda") > MAX_JPEG_SCANS:
        return False
    try:
        with Image.open(io.BytesIO(cover.image), formats=formats[:1]) as image:
            # The size is known before any pixel is decoded.
            if image.format not in formats or max(image.size) > MAX_COVER_SIDE:
                return False
            image.load()
    except Exception:  # Pillow raises many kinds for a broken file.
        return False
    return True


def _result(row: dict[str, Any]) -> dict[str, Any]:
    """The server decides the status; the model only says what it saw."""
    cover = CoverRow.model_validate(row)
    if cover.status in ("unreadable", "non_book"):
        return _blank(cover.status)
    text = {"title": cover.title, "author": cover.author, "publisher": cover.publisher}
    sure = {
        name: value if text[name] else 0
        for name, value in cover.field_confidence.model_dump().items()
    }
    filled = [sure[name] for name in text if text[name]]
    doubtful = not cover.title or min(cover.confidence, *filled) < LOW_CONFIDENCE
    return {
        "status": "needs_attention" if doubtful else "ready",
        **text,
        "confidence": cover.confidence,
        "field_confidence": sure,
    }


def _blank(status: str) -> dict[str, Any]:
    return {
        "status": status,
        "title": "",
        "author": "",
        "publisher": "",
        "confidence": 0,
        "field_confidence": {"title": 0, "author": 0, "publisher": 0},
    }


def _reply(payload: ExtractIn, rows: pipeline.Rows, usage: pipeline.Usage) -> dict[str, Any]:
    """Every item once, in the order sent. An item without a row was not usable."""
    items = []
    for item in payload.items:
        row = rows.get(item.id, {"error": "invalid_input"})
        if "error" in row:
            row = {**_blank("error"), "error": row["error"]}
        items.append({"id": item.id, **row})
    return {"request_id": str(payload.request_id), "items": items, "usage": usage}
