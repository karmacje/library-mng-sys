import base64
import io
import json
import logging
from uuid import uuid4

import httpx2
import pytest
from PIL import Image, ImageFile

from app.ai.extract_prompt import EXTRACT_SCHEMA
from app.ai.gemini import ModelReply

NO_USAGE = {"input_tokens": 0, "output_tokens": 0}
ZERO = {"title": 0, "author": 0, "publisher": 0}


def image(kind="JPEG", size=(40, 60), **options):
    file = io.BytesIO()
    Image.effect_noise(size, 50).save(file, kind, **options)
    return file.getvalue()


def cover(id, data=None, mime_type="image/jpeg"):
    return {"id": id, "mime_type": mime_type, "data": encode(image() if data is None else data)}


def encode(data):
    return base64.b64encode(data).decode()


def body(*items, **extra):
    return {"request_id": str(uuid4()), "items": list(items), **extra}


def covers(n):
    data = image()
    return [cover(f"c{i}", data) for i in range(n)]


def row(id="c0", **changes):
    return {
        "id": id,
        "status": "ready",
        "title": "Noli Me Tángere",
        "author": "José Rizal",
        "publisher": "Anvil",
        "confidence": 0.9,
        "field_confidence": {"title": 0.9, "author": 0.9, "publisher": 0.9},
        **changes,
    }


def reply(*rows):
    return ModelReply(json.dumps({"items": rows}), input_tokens=50, output_tokens=20)


def read_one(client, generate, **changes):
    generate.script = [reply(row(**changes))]
    response = client.post("/api/extract", json=body(cover("c0")))
    assert response.status_code == 200
    return response.json()["items"][0]


def code(response):
    return response.status_code, response.json()["error"]["code"]


def test_happy_path(owner, generate, caplog):
    sent = body(
        cover("b"),
        cover("a", image("PNG"), "image/png"),
        cover("c", image("WEBP"), "image/webp"),
    )
    generate.script = [
        ModelReply("", "MAX_TOKENS", input_tokens=9, output_tokens=4),
        reply(row("a"), row("b")),
        reply(row("c")),
    ]
    with caplog.at_level(logging.INFO):
        response = owner.post("/api/extract", json=sent)
    assert response.status_code == 200
    assert response.json() == {
        "request_id": sent["request_id"],
        "items": [row("b"), row("a"), row("c")],
        "usage": {"input_tokens": 109, "output_tokens": 44},
    }
    assert "in=109 out=44" in caplog.text
    assert "Rizal" not in caplog.text and sent["items"][0]["data"][:40] not in caplog.text

    first = generate.calls[0]
    assert first["contents"][::2] == ["Cover ID: b", "Cover ID: a", "Cover ID: c"]
    assert [part.inline_data.mime_type for part in first["contents"][1::2]] == [
        "image/jpeg",
        "image/png",
        "image/webp",
    ]
    assert encode(first["contents"][1].inline_data.data) == sent["items"][0]["data"]
    assert first["schema"] == EXTRACT_SCHEMA and first["images"] is True


@pytest.mark.parametrize(("count", "cap"), [(1, 1024), (4, 1200), (6, 1800)])
def test_cap(owner, generate, count, cap):
    assert owner.post("/api/extract", json=body(*covers(count))).status_code == 200
    assert [call["max_tokens"] for call in generate.calls] == [cap]


def test_cap_after_split(owner, generate):
    generate.script = [ModelReply("", "MAX_TOKENS")]
    assert owner.post("/api/extract", json=body(*covers(6))).status_code == 200
    assert [call["max_tokens"] for call in generate.calls] == [1800, 1024, 1024]


def test_blank_optional_fields(owner, generate):
    item = read_one(owner, generate, author=" ", publisher="")
    assert item["status"] == "ready"
    assert (item["author"], item["publisher"]) == ("", "")
    assert item["field_confidence"] == {"title": 0.9, "author": 0, "publisher": 0}


@pytest.mark.parametrize(
    ("changes", "status"),
    [
        ({"confidence": 0.75, "field_confidence": dict.fromkeys(ZERO, 0.75)}, "ready"),
        ({"confidence": 0.7499}, "needs_attention"),
        ({"field_confidence": {"title": 0.74, "author": 1, "publisher": 1}}, "needs_attention"),
        ({"field_confidence": {"title": 1, "author": 1, "publisher": 0.74}}, "needs_attention"),
        ({"title": "  "}, "needs_attention"),
        ({"status": "needs_attention"}, "ready"),
    ],
)
def test_thresholds(owner, generate, changes, status):
    assert read_one(owner, generate, **changes)["status"] == status


@pytest.mark.parametrize("status", ["unreadable", "non_book"])
def test_non_book_unreadable(owner, generate, status):
    assert read_one(owner, generate, status=status) == {
        "id": "c0",
        "status": status,
        "title": "",
        "author": "",
        "publisher": "",
        "confidence": 0,
        "field_confidence": ZERO,
    }


def test_reply_ids(owner, generate):
    generate.script = [
        reply(row("c4"), row("c1"), row("c1"), row("zz"), row("c2", confidence=1.5), row("c0"))
    ]
    items = owner.post("/api/extract", json=body(*covers(5))).json()["items"]
    assert [item["id"] for item in items] == ["c0", "c1", "c2", "c3", "c4"]
    assert [item.get("error") for item in items] == [
        None,
        "invalid_model_reply",
        "invalid_model_reply",
        "invalid_model_reply",
        None,
    ]
    assert items[1] == {
        "id": "c1",
        "status": "error",
        "title": "",
        "author": "",
        "publisher": "",
        "confidence": 0,
        "field_confidence": ZERO,
        "error": "invalid_model_reply",
    }


@pytest.mark.parametrize(
    "changes",
    [
        {"confidence": float("nan")},
        {"confidence": "0.9"},
        {"confidence": True},
        {"field_confidence": {"title": 1}},
        {"status": "great"},
        {"title": None},
        {"title": "x" * 1001},
        {"author": "\ud800"},
        {"extra": 1},
    ],
)
def test_malformed_row(owner, generate, changes):
    assert read_one(owner, generate, **changes)["error"] == "invalid_model_reply"


def test_text_is_normalised(owner, generate):
    assert read_one(owner, generate, title=" Cafe\u0301 ")["title"] == "Café"


def test_request_limits(owner, demo, generate):
    def post(client, *items, **extra):
        return code(client.post("/api/extract", json=body(*items, **extra)))

    assert post(owner, *covers(7)) == (422, "batch_full")
    assert post(demo, *covers(6)) == (422, "batch_full")
    bad = [
        [],
        covers(1) * 2,
        [cover("")],
        [cover("a b")],
        [cover("a\n")],
        [cover("x" * 101)],
        [{"id": "a", "mime_type": 1, "data": ""}],
        [{"id": "a", "mime_type": "image/jpeg", "data": None}],
        [{"id": "a", "mime_type": "image/jpeg"}],
        [{**cover("a"), "url": "http://x"}],
    ]
    for items in bad:
        assert post(owner, *items) == (422, "invalid_input")
    assert post(owner, *covers(1), skip_cache="yes") == (422, "invalid_input")
    assert post(owner, *covers(1), request_id="1") == (422, "invalid_input")
    assert generate.calls == []
    assert owner.post("/api/extract", json=body(*covers(6))).status_code == 200
    assert demo.post("/api/extract", json=body(*covers(5))).status_code == 200


def test_bad_item_isolated(owner, generate):
    good = image()
    huge = image("PNG", (4097, 1))
    sent = body(
        cover("good", good),
        {"id": "base64", "mime_type": "image/jpeg", "data": "not base64!"},
        cover("cut", good[: len(good) // 2]),
        cover("wrong", image("PNG")),
        cover("gif", image("GIF"), "image/gif"),
        cover("huge", huge, "image/png"),
    )
    items = owner.post("/api/extract", json=sent).json()["items"]
    assert [item["status"] for item in items] == ["ready"] + ["error"] * 5
    assert {item["error"] for item in items[1:]} == {"invalid_input"}
    assert generate.calls[0]["contents"][::2] == ["Cover ID: good"]

    assert owner.post("/api/extract", json=body(cover("x", b""))).json()["usage"] == NO_USAGE
    assert len(generate.calls) == 1


def test_size_checked_before_decoding(owner, monkeypatch):
    decoded = []
    monkeypatch.setattr(ImageFile.ImageFile, "load", lambda self: decoded.append(self.size))
    sent = body(cover("ok"), cover("huge", image(size=(4097, 1))))
    items = owner.post("/api/extract", json=sent).json()["items"]
    assert [item["status"] for item in items] == ["ready", "error"]
    assert decoded == [(40, 60)]


def test_phone_jpeg(owner):
    pictures = image("MPO", save_all=True, append_images=[Image.new("L", (40, 60))])
    items = owner.post("/api/extract", json=body(cover("a", pictures))).json()["items"]
    assert items[0]["status"] == "ready"


def test_cover_too_large(owner, generate):
    limit = 600 * 1024
    fits = image() + b"\0" * (limit - len(image()))
    ok = owner.post("/api/extract", json=body(cover("a", fits[:limit])))
    assert ok.json()["items"][0]["status"] == "ready"
    generate.calls.clear()
    over = owner.post("/api/extract", json=body(cover("b"), cover("a", b"\0" * (limit + 1))))
    assert code(over) == (413, "too_large")
    assert generate.calls == []


def test_request_error(owner, generate):
    generate.script = [httpx2.ReadTimeout("slow"), httpx2.ReadTimeout("slow")]
    assert code(owner.post("/api/extract", json=body(cover("a")))) == (504, "timeout")
    assert len(generate.calls) == 2


def test_jpeg_with_endless_scans(owner, generate):
    progressive = image(progressive=True)
    bomb = progressive + b"\xff\xda" * 31
    sent = body(cover("photo", progressive), cover("bomb", bomb))
    items = owner.post("/api/extract", json=sent).json()["items"]
    assert [item["status"] for item in items] == ["ready", "error"]
