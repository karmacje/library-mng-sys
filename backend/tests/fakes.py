import json
import time
from typing import Any

from pydantic import BaseModel, ConfigDict, field_validator

from app.ai.gemini import ModelReply
from app.errors import CODES, AppError

_ITEM_CODES = ("invalid_model_reply", "refused")


class Queued(BaseModel):
    """What one call does. The browser tests send it to `/__test/ai`."""

    model_config = ConfigDict(extra="forbid")

    rows: list[dict[str, Any]] = []  # Changes the automatic rows, by position.
    error: str | None = None
    retry_after_seconds: float | None = None
    delay_ms: int = 0

    @field_validator("error")
    @classmethod
    def known(cls, code: str | None) -> str | None:
        if code is not None and code not in CODES and code not in _ITEM_CODES:
            raise ValueError("not a code of the parent spec")
        return code


class FakeGenerate:
    """Stands in for Gemini. Gives each item in `script` once (a ModelReply, or an exception
    to raise), then sensible automatic replies, changed by the next entry of `queue`.
    `calls` records the arguments."""

    def __init__(self) -> None:
        self.script: list[ModelReply | Exception] = []
        self.queue: list[Queued] = []
        self.calls: list[dict[str, Any]] = []

    def __call__(self, contents: list[Any], **options: Any) -> ModelReply:
        self.calls.append({"contents": contents, **options})
        if self.script:
            reply = self.script.pop(0)
            if isinstance(reply, Exception):
                raise reply
            return reply
        entry = self.queue.pop(0) if self.queue else Queued()
        time.sleep(entry.delay_ms / 1000)
        if entry.error == "refused":
            return ModelReply("", blocked=True)
        if entry.error == "invalid_model_reply":
            return ModelReply("not JSON")
        if entry.error:
            # An AppError is final: the pipeline does not call again, so one entry is one call.
            raise AppError(entry.error, retry_after=entry.retry_after_seconds)
        rows = self._covers(contents) if options["images"] else self._genres(contents, options)
        for row, change in zip(rows, entry.rows, strict=False):
            sure = row.get("field_confidence", {}) | change.get("field_confidence", {})
            row |= change | ({"field_confidence": sure} if sure else {})
        return ModelReply(json.dumps({"items": rows}), input_tokens=100, output_tokens=10)

    @staticmethod
    def _covers(contents: list[Any]) -> list[dict]:
        ids = [
            c.removeprefix("Cover ID: ")
            for c in contents
            if isinstance(c, str) and c.startswith("Cover ID: ")
        ]
        sure = {"title": 0.95, "author": 0.95, "publisher": 0.95}
        return [
            {
                "id": i,
                "status": "ready",
                "title": f"Title {i}",
                "author": f"Author {i}",
                "publisher": f"Publisher {i}",
                "confidence": 0.95,
                "field_confidence": sure,
            }
            for i in ids
        ]

    @staticmethod
    def _genres(contents: list[Any], options: dict[str, Any]) -> list[dict]:
        allowed = options["schema"]["properties"]["items"]["items"]["properties"]["subgenre_id"]
        return [
            {"id": item["id"], "subgenre_id": allowed["enum"][0], "confidence": 0.9}
            for item in json.loads(contents[0])["items"]
        ]
