"""Sorts books into sub-genres and finds duplicates (BE-5). Saves nothing."""

import re
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field, StrictBool, field_validator

from app import store
from app.ai import pipeline
from app.ai.classify_prompt import (
    CLASSIFY_PROMPT_VERSION,
    CLASSIFY_SYSTEM,
    classify_contents,
    classify_schema,
)
from app.ai.gemini import Generate, ModelReply, get_generate
from app.auth import Caller, get_caller
from app.config import Settings, get_settings
from app.db import Db, get_db
from app.errors import AppError
from app.schemas import ItemId, Model, Text

router = APIRouter(prefix="/api")

LOW_CONFIDENCE = 0.75
DEMO_ITEMS = 5
# The whitespace of the SQL function book_match, and the colon. Keep the two in step.
_SPACES = re.compile(
    "[\u0009-\u000d\u0020:\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+"
)


class ClassifyItem(Model):
    id: ItemId
    title: Text
    author: Text
    publisher: Text


class ClassifyRequest(Model):
    request_id: UUID
    skip_cache: StrictBool = False
    items: Annotated[list[ClassifyItem], Field(min_length=1, max_length=30)]

    @field_validator("items")
    @classmethod
    def unique_ids(cls, items: list[ClassifyItem]) -> list[ClassifyItem]:
        if len({item.id for item in items}) < len(items):
            raise ValueError("each id must be unique")
        return items


class ModelRow(BaseModel):
    subgenre_id: str
    confidence: Annotated[float, Field(strict=True, ge=0, le=1)]


def book_match(text: str) -> str:
    """The Python copy of the SQL rule, only for duplicates inside one batch."""
    text = _SPACES.sub(" ", text).strip(" ")
    # One character at a time, as PostgreSQL does it: a whole word gives another end to ΟΔΥΣΣΕΥΣ.
    return "".join("i" if c == "İ" else c.lower() for c in text)


@router.post("/classify")
def classify(
    body: ClassifyRequest,
    request: Request,
    caller: Annotated[Caller, Depends(get_caller)],
    db: Annotated[Db, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
    generate: Annotated[Generate, Depends(get_generate)],
) -> dict[str, Any]:
    if caller.role == "demo" and len(body.items) > DEMO_ITEMS:
        raise AppError("batch_full")

    def work() -> dict[str, Any]:
        taxonomy = db.rpc("get_taxonomy")
        results = _catalog_matches(db, body.items) if caller.role == "owner" else {}
        first_of = _batch_matches([item for item in body.items if item.id not in results])
        to_sort = {i.id: i for i in body.items if i.id not in results and i.id not in first_of}

        usage = {"input_tokens": 0, "output_tokens": 0}
        if to_sort:
            rows, usage = store.with_cache(
                db,
                settings,
                caller,
                kind="classify",
                prompt_version=CLASSIFY_PROMPT_VERSION,
                taxonomy=taxonomy,
                inputs={i.id: [i.title, i.author, i.publisher] for i in to_sort.values()},
                skip_cache=body.skip_cache,
                run=lambda ids: _sort(generate, taxonomy["genres"], [to_sort[i] for i in ids]),
            )
            results |= {item_id: _result(rows[item_id]) for item_id in to_sort}
        for item_id, first in first_of.items():
            results[item_id] = results[first] | {"duplicate": {"type": "batch", "of": first}}

        request.state.usage = usage
        return {
            "request_id": str(body.request_id),
            "items": [{"id": item.id} | results[item.id] for item in body.items],
            "usage": usage,
        }

    return store.once(db, settings, request, caller, "classify", body.model_dump(mode="json"), work)


def _catalog_matches(db: Db, items: list[ClassifyItem]) -> dict[str, dict[str, Any]]:
    titled = [item.model_dump() for item in items if book_match(item.title)]
    found = db.rpc("find_books", {"p_items": titled}) if titled else []
    return {
        row["id"]: {
            "status": "ready",
            "genre_id": row["book"]["genre_id"],
            "subgenre_id": row["book"]["subgenre_id"],
            "confidence": 1,
            "duplicate": {"type": "catalog", "book": row["book"]},
        }
        for row in found
    }


def _batch_matches(items: list[ClassifyItem]) -> dict[str, str]:
    """Maps each repeated item to the first item that is the same book."""
    seen: dict[tuple[str, ...], str] = {}
    first_of = {}
    for item in items:
        key = tuple(book_match(text) for text in (item.title, item.author, item.publisher))
        if key[0] and seen.setdefault(key, item.id) != item.id:
            first_of[item.id] = seen[key]
    return first_of


def _sort(
    generate: Generate, genres: list[dict[str, Any]], items: list[ClassifyItem]
) -> tuple[store.Rows, store.Usage]:
    genre_of = {sub["id"]: genre["id"] for genre in genres for sub in genre["subgenres"]}

    def call(part: list[ClassifyItem]) -> ModelReply:
        return generate(
            classify_contents(genres, [item.model_dump() for item in part]),
            schema=classify_schema(list(genre_of)),
            system=CLASSIFY_SYSTEM,
            max_tokens=min(max(150 * len(part), 512), 6144),
            images=False,
        )

    def parse(raw: dict[str, Any]) -> dict[str, Any]:
        row = ModelRow.model_validate(raw)
        if row.subgenre_id not in genre_of:
            raise ValueError("not in the genre list")
        return {
            "status": "ready" if row.confidence >= LOW_CONFIDENCE else "needs_attention",
            "genre_id": genre_of[row.subgenre_id],
            "subgenre_id": row.subgenre_id,
            "confidence": row.confidence,
        }

    return pipeline.run(items, call, parse)


def _result(row: dict[str, Any]) -> dict[str, Any]:
    failed = {"status": "error", "genre_id": None, "subgenre_id": None, "confidence": 0}
    return (failed | row if "error" in row else row) | {"duplicate": None}
