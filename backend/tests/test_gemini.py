import json
import logging
import re
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import httpx2
import pytest
from google.genai import errors, types

from app.ai import gemini
from app.errors import AppError

SCHEMA = {"type": "object", "properties": {"items": {"type": "array"}}, "required": ["items"]}
SECRET = "secret-sdk-text"


def _camel(pairs):
    """The SDK writes some nested names in snake_case; the API reads both."""
    return {re.sub("_(.)", lambda m: m[1].upper(), key): value for key, value in pairs}


class Google(ThreadingHTTPServer):
    """A local server in place of Gemini. `status`, `body` and `delay` set its answer."""

    daemon_threads = True

    def __init__(self):
        super().__init__(("127.0.0.1", 0), Handler)
        self.status, self.body, self.delay, self.requests = 200, answer(), 0, []


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        raw = self.rfile.read(int(self.headers["Content-Length"]))
        sent = json.loads(raw, object_pairs_hook=_camel)
        self.server.requests.append((self.path, sent, self.headers))
        time.sleep(self.server.delay)
        body = json.dumps(self.server.body).encode()
        try:
            self.send_response(self.server.status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except OSError:
            pass  # The client gave up waiting.

    def log_message(self, *args):
        pass


def answer(**changes):
    return {
        "candidates": [{"content": {"parts": [{"text": '{"items": []}'}]}, "finishReason": "STOP"}],
        "usageMetadata": {
            "promptTokenCount": 560,
            "candidatesTokenCount": 30,
            "thoughtsTokenCount": 4,
        },
        **changes,
    }


@pytest.fixture
def google(monkeypatch):
    server = Google()
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setenv("GOOGLE_GEMINI_BASE_URL", f"http://127.0.0.1:{server.server_port}")
    monkeypatch.setenv("NO_PROXY", "127.0.0.1")
    gemini._client.cache_clear()
    yield server
    gemini._client.cache_clear()
    server.shutdown()
    server.server_close()


@pytest.fixture
def ask(settings, google):
    def call(images=True):
        image = types.Part.from_bytes(data=b"picture", mime_type="image/jpeg")
        return gemini.get_generate(settings)(
            ["Cover ID: a", image], schema=SCHEMA, system="Rules", max_tokens=1024, images=images
        )

    return call


def test_sdk_request(ask, google, monkeypatch):
    assert ask() == gemini.ModelReply('{"items": []}', "STOP", False, 560, 34)
    path, sent, headers = google.requests[0]
    assert path == "/v1beta/models/gemini-test:generateContent"
    assert headers["x-goog-api-key"] == "test-gemini-key"
    assert headers["x-server-timeout"] == "30"
    assert sent["systemInstruction"]["parts"] == [{"text": "Rules"}]
    parts = [part for content in sent["contents"] for part in content["parts"]]
    assert parts[0] == {"text": "Cover ID: a"}
    assert parts[1]["inlineData"] == {"data": "cGljdHVyZQ==", "mimeType": "image/jpeg"}
    assert sent["generationConfig"] == {
        "responseMimeType": "application/json",
        "responseJsonSchema": SCHEMA,
        "maxOutputTokens": 1024,
        "thinkingConfig": {"thinkingLevel": "MINIMAL"},
        "mediaResolution": "MEDIA_RESOLUTION_MEDIUM",
    }

    ask(images=False)
    assert "mediaResolution" not in google.requests[1][1]["generationConfig"]

    for google.status in (429, 503):
        google.requests.clear()
        with pytest.raises(errors.APIError):
            ask()
        assert len(google.requests) == 1

    google.status, google.delay = 200, 1
    monkeypatch.setattr(gemini, "GEMINI_TIMEOUT_MS", 200)
    gemini._client.cache_clear()
    google.requests.clear()
    with pytest.raises(httpx2.ReadTimeout):
        ask()
    assert len(google.requests) == 1


def test_no_candidates(ask, google):
    google.body = {"promptFeedback": {"blockReason": "SAFETY"}}
    assert ask() == gemini.ModelReply("", "", True, 0, 0)
    google.body = {}
    assert ask() == gemini.ModelReply("", "", False, 0, 0)


def test_setup_errors(ask, google, settings):
    settings.gemini_model = "../models/x"
    with pytest.raises(AppError, match="not_configured"):
        ask()
    settings.gemini_model, key = "gemini-test", settings.gemini_api_key
    settings.gemini_api_key = None
    with pytest.raises(AppError, match="not_configured"):
        ask()
    assert google.requests == []

    settings.gemini_api_key = key
    invalid = {"error": {"details": [{"reason": "API_KEY_INVALID"}]}}
    for status, body, code in (
        (401, {}, "auth_rejected"),
        (403, {}, "auth_rejected"),
        (400, invalid, "auth_rejected"),
        (400, {"error": {"message": "API_KEY_INVALID"}}, "internal_error"),
        (404, {}, "not_configured"),
    ):
        google.status, google.body = status, body
        with pytest.raises(errors.ClientError) as caught:
            ask()
        assert gemini.map_error(caught.value).code == code


@pytest.mark.parametrize("status", [400, 403, 404, 429, 500])
def test_no_leak(google, settings, make_client, status, caplog):
    from app.main import app
    from tests.conftest import OWNER_HEADERS
    from tests.test_extract import body, cover

    client = make_client(OWNER_HEADERS)
    del app.dependency_overrides[gemini.get_generate]
    google.status = status
    google.body = {
        "error": {
            "code": status,
            "message": SECRET,
            "status": SECRET,
            "details": [{"reason": SECRET}],
        }
    }
    with caplog.at_level(logging.DEBUG):
        response = client.post("/api/extract", json=body(cover("a")))
    assert response.status_code >= 400
    assert google.requests
    for secret in (SECRET, "test-gemini-key", "Traceback"):
        assert secret not in response.text + caplog.text
    assert f"ai_error type={'Server' if status == 500 else 'Client'}Error" in caplog.text


def test_client_outlives_the_call(ask, google, monkeypatch):
    # What simultaneous first calls get: a client that the cache does not hold.
    monkeypatch.setattr(gemini, "_client", gemini._client.__wrapped__)
    monkeypatch.setattr(gemini._client, "cache_clear", lambda: None, raising=False)
    assert ask().text == '{"items": []}'
