import json
from typing import Any

from app.ai.gemini import ModelReply


class FakeGenerate:
    """Stands in for Gemini. Gives each item in `script` once (a ModelReply, or an exception
    to raise), then sensible automatic replies. `calls` records the arguments."""

    def __init__(self) -> None:
        self.script: list[ModelReply | Exception] = []
        self.calls: list[dict[str, Any]] = []

    def __call__(self, contents: list[Any], **options: Any) -> ModelReply:
        self.calls.append({"contents": contents, **options})
        if self.script:
            reply = self.script.pop(0)
            if isinstance(reply, Exception):
                raise reply
            return reply
        rows = self._covers(contents) if options["images"] else self._genres(contents, options)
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
