"""The genre list: read and change. The rules live in the SQL function `change_taxonomy`."""

from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends
from pydantic import Field

from app.auth import get_caller, require_owner
from app.db import Db, get_db
from app.schemas import Model, Text

router = APIRouter(prefix="/api")

Name = Annotated[Text, Field(min_length=1, max_length=120)]


class AddGenre(Model):
    action: Literal["add_genre"]
    name: Name
    subgenre_name: Name


class AddSubgenre(Model):
    action: Literal["add_subgenre"]
    genre_id: UUID
    name: Name


class Rename(Model):
    action: Literal["rename_genre", "rename_subgenre"]
    id: UUID
    name: Name


class Move(Model):
    action: Literal["move_genre", "move_subgenre"]
    id: UUID
    position: Annotated[int, Field(ge=0, strict=True)]


class Delete(Model):
    action: Literal["delete_genre", "delete_subgenre"]
    id: UUID
    move_books_to: UUID | None = None


Change = Annotated[
    AddGenre | AddSubgenre | Rename | Move | Delete,
    Field(discriminator="action"),
]


@router.get("/taxonomy", dependencies=[Depends(get_caller)])
def read_taxonomy(db: Annotated[Db, Depends(get_db)]) -> dict[str, Any]:
    return db.rpc("get_taxonomy")


@router.post("/taxonomy", dependencies=[Depends(require_owner)])
def change_taxonomy(change: Change, db: Annotated[Db, Depends(get_db)]) -> dict[str, Any]:
    return db.rpc("change_taxonomy", {"p_input": change.model_dump(mode="json")})
