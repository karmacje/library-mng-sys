import json
import logging
from uuid import UUID, uuid4

import pytest
from fastapi import APIRouter, FastAPI
from fastapi.testclient import TestClient

from app import main
from app.errors import CODES, AppError
from app.middleware import MAX_BODY_BYTES, RequestMiddleware
from app.schemas import Model, Text

router = APIRouter()


class Body(Model):
    request_id: str | None = None
    title: Text = ""


@router.post("/echo")
def echo(body: Body) -> dict[str, str]:
    return {"title": body.title}


@router.post("/boom")
def boom() -> None:
    raise RuntimeError("secret-text")


@pytest.fixture
def client() -> TestClient:
    app = FastAPI()
    app.add_middleware(RequestMiddleware)
    app.exception_handlers.update(main.app.exception_handlers)
    app.include_router(router)
    return TestClient(app)


def test_code_table():
    expected = {
        "invalid_input": (422, "fix_input"),
        "too_large": (413, "fix_input"),
        "batch_full": (422, "scan_this_batch"),
        "unauthenticated": (401, "sign_in"),
        "not_found": (404, "reload"),
        "duplicate": (409, "choose_duplicate_action"),
        "genre_in_use": (409, "choose_replacement"),
        "demo_limit_reached": (429, "come_back_tomorrow"),
        "rate_limited": (429, "wait"),
        "quota_exhausted": (429, "try_later"),
        "not_configured": (503, "check_setup"),
        "auth_rejected": (503, "check_setup"),
        "ai_unavailable": (503, "retry"),
        "timeout": (504, "retry"),
        "database_unavailable": (503, "retry"),
        "internal_error": (500, "retry"),
    }
    assert {code: row[:2] for code, row in CODES.items()} == expected


def test_retry_after():
    for code, (status, *_) in CODES.items():
        error = AppError(code, retry_after=3.2).envelope("x")["error"]
        assert error.get("retry_after_seconds") == (4 if status == 429 else None)


def test_content_length_limit(client):
    response = client.post("/echo", content=b"x" * (MAX_BODY_BYTES + 1))
    assert response.status_code == 413
    assert response.json()["error"]["code"] == "too_large"


def test_streamed_limit(client):
    chunks = (b"x" * 1024 * 1024 for _ in range(5))
    response = client.post("/echo", content=chunks)
    assert "content-length" not in response.request.headers
    assert response.status_code == 413
    assert response.json()["error"]["code"] == "too_large"


def test_unknown_field(client):
    response = client.post("/echo", json={"colour": "private-value"})
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "invalid_input"
    assert "colour" in response.json()["error"]["message"]
    assert "private-value" not in response.text


def test_request_id(client):
    sent = str(uuid4())
    assert client.post("/echo", json={"request_id": sent, "x": 1}).json()["request_id"] == sent
    new = client.post("/echo", json={"request_id": "no", "x": 1}).json()["request_id"]
    assert UUID(new)


def test_malformed_json(client):
    response = client.post("/echo", content=b"{", headers={"Content-Type": "application/json"})
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "invalid_input"


def test_unknown_route(client):
    assert client.get("/nope").status_code == 404
    assert client.get("/nope").json()["error"]["code"] == "not_found"
    assert client.get("/echo").status_code == 405
    assert client.get("/echo").json()["error"]["code"] == "invalid_input"


def test_unhandled_is_sanitized(client, caplog):
    with caplog.at_level(logging.INFO):
        response = client.post("/boom")
    assert response.status_code == 500
    assert response.json()["error"]["code"] == "internal_error"
    assert "secret-text" not in response.text + caplog.text
    assert "RuntimeError" in caplog.text


def test_log_line(client, caplog):
    sent = str(uuid4())
    with caplog.at_level(logging.INFO):
        client.post(
            "/echo?q=private-query",
            json={"request_id": sent, "title": "private-title", "x": 1},
            headers={"Authorization": "Bearer private-token"},
        )
    line = next(r.getMessage() for r in caplog.records if r.name == "app")
    assert sent in line and "code=invalid_input" in line and "ms=" in line
    assert "private" not in caplog.text


@pytest.mark.parametrize("title", ["a\0b", "\ud800", "x" * 1001])
def test_text_is_checked(client, title):
    response = client.post("/echo", content=json.dumps({"title": title}))
    assert response.status_code == 422


def test_text_is_normalised(client):
    assert client.post("/echo", json={"title": "  Cafe\u0301 "}).json() == {"title": "Café"}


def test_too_many_fields(client):
    for sent in ({f"k{i}": 1 for i in range(1001)}, {"items": [{"a": 1, "b": 2}] * 600}):
        response = client.post("/echo", json=sent)
        assert response.status_code == 422
        assert response.json()["error"]["message"] == "The request has too many fields."
