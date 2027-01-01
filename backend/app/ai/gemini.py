"""The one place that calls Gemini (BE-4)."""

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from app.errors import AppError


@dataclass(frozen=True)
class ModelReply:
    text: str
    finish_reason: str = "STOP"
    blocked: bool = False
    input_tokens: int = 0
    output_tokens: int = 0


Generate = Callable[..., ModelReply]


def get_generate() -> Generate:
    def generate(
        contents: list[Any], *, schema: dict, system: str, max_tokens: int, images: bool
    ) -> ModelReply:
        """`contents`: strings and `google.genai.types.Part` images, in order."""
        raise AppError("not_configured")  # BE-4 puts the real call here.

    return generate
