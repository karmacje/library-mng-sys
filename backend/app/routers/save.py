"""Saves a reviewed batch to the Catalog (BE-6)."""

from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends
from pydantic import AfterValidator, Field, StrictBool, StrictInt

from app.auth import require_owner
from app.db import Db, get_db
from app.schemas import Model, Text

router = APIRouter(prefix="/api")


class SaveItem(Model):
    receipt: UUID
    # Text is trimmed of every space that book_match knows, so one character is enough.
    title: Annotated[Text, Field(min_length=1)]
    author: Text
    publisher: Text
    subgenre_id: UUID
    copies: Annotated[StrictInt, Field(ge=1, le=1_000_000)]
    duplicate_action: Literal["add_copy"] | None = None
    # The browser has put its photo in Storage.
    photo: StrictBool = False


def _unique_receipts(items: list[SaveItem]) -> list[SaveItem]:
    if len({item.receipt for item in items}) < len(items):
        raise ValueError("each receipt may appear only once")
    return items


class SaveRequest(Model):
    request_id: UUID
    items: Annotated[
        list[SaveItem], Field(min_length=1, max_length=30), AfterValidator(_unique_receipts)
    ]


@router.post("/books/save", dependencies=[Depends(require_owner)])
def save(body: SaveRequest, db: Annotated[Db, Depends(get_db)]) -> dict[str, Any]:
    items = body.model_dump(mode="json")["items"]
    return {"request_id": body.request_id, "items": db.rpc("save_books", {"p_items": items})}
