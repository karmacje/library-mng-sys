"""BE-7: the Catalog. Owner only."""

import csv
from collections.abc import AsyncIterator
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from fastapi.responses import StreamingResponse
from pydantic import Field, StrictInt, model_validator

from app.auth import require_owner
from app.db import Db, get_db
from app.schemas import Model, Text

router = APIRouter(prefix="/api/books", dependencies=[Depends(require_owner)])
Database = Annotated[Db, Depends(get_db)]

CSV_HEADER = ("title", "author", "publisher", "copies", "genre", "sub_genre")


class Filters(Model):
    q: Annotated[Text, Field(max_length=200)] = ""
    genre_id: UUID | None = None
    subgenre_id: UUID | None = None
    sort: Literal["title", "copies"] = "title"


class PageFilters(Filters):
    page: Annotated[int, Field(ge=1, le=100_000)] = 1


class BookChanges(Model):
    """Every field may be left out, but none may be null."""

    title: Annotated[Text, Field(min_length=1)] = None
    author: Text = None
    publisher: Text = None
    copies: Annotated[StrictInt, Field(ge=1, le=1_000_000)] = None
    subgenre_id: UUID = None

    @model_validator(mode="after")
    def not_empty(self):
        if not self.model_fields_set:
            raise ValueError("needs at least one field to change")
        return self


def _list(db: Db, filters: Filters, page: int | None) -> dict[str, Any]:
    return db.rpc(
        "list_books",
        {
            "p_q": filters.q,
            "p_genre": filters.genre_id and str(filters.genre_id),
            "p_sub": filters.subgenre_id and str(filters.subgenre_id),
            "p_sort": filters.sort,
            "p_page": page,
        },
    )


def _safe(cell: str) -> str:
    """A spreadsheet must show the text, not run it as a formula."""
    risky = cell.startswith(("\t", "\r", "\n")) or cell.lstrip().startswith(("=", "+", "-", "@"))
    return f"'{cell}" if risky else cell


class _Echo:
    """Makes `writerow` return its line."""

    def write(self, line: str) -> str:
        return line


async def _csv(books: list[dict[str, Any]]) -> AsyncIterator[str]:
    writer = csv.writer(_Echo(), quoting=csv.QUOTE_ALL, lineterminator="\r\n")
    yield "\ufeff" + writer.writerow(CSV_HEADER)
    lines = []
    for book in books:
        texts = [_safe(book[key]) for key in ("title", "author", "publisher", "genre", "subgenre")]
        lines.append(writer.writerow([*texts[:3], book["copies"], *texts[3:]]))
    # Many at once: sending each line on its own takes most of the time.
    for start in range(0, len(lines), 1000):
        yield "".join(lines[start : start + 1000])


@router.get("")
def list_books(db: Database, filters: Annotated[PageFilters, Query()]) -> dict[str, Any]:
    return _list(db, filters, filters.page)


@router.get("/export")
def export_books(db: Database, filters: Annotated[Filters, Query()]) -> StreamingResponse:
    return StreamingResponse(
        _csv(_list(db, filters, None)["items"]),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="catalog.csv"'},
    )


@router.patch("/{id}")
def edit_book(db: Database, id: UUID, changes: BookChanges) -> dict[str, Any]:
    fields = changes.model_dump(mode="json", exclude_unset=True)
    return db.rpc("edit_book", {"p_id": str(id), "p_changes": fields})


@router.delete("/{id}", status_code=204)
def delete_book(db: Database, id: UUID) -> None:
    db.rpc("delete_book", {"p_id": str(id)})
