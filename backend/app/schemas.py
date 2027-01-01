"""Types shared by every endpoint. A feature's own models live in its router."""

import unicodedata
from typing import Annotated

from pydantic import AfterValidator, BaseModel, ConfigDict, Field


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid")


def clean_text(value: str) -> str:
    try:
        value.encode()
    except UnicodeEncodeError:
        raise ValueError("holds characters that are not valid text") from None
    if "\0" in value:
        raise ValueError("holds characters that are not valid text")
    value = unicodedata.normalize("NFC", value).strip()
    if len(value) > 1000:
        raise ValueError("holds at most 1,000 characters")
    return value


Text = Annotated[str, AfterValidator(clean_text)]
ItemId = Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{1,100}$")]
