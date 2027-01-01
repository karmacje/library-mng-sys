import json
from types import SimpleNamespace

import httpx2
import pytest
from google.genai import errors

from app.ai import pipeline
from app.ai.gemini import ModelReply
from app.errors import AppError

CUT = ModelReply("{", "MAX_TOKENS", input_tokens=7, output_tokens=5)
SLOW = httpx2.ReadTimeout("slow")


def server_error(status=503):
    return errors.ServerError(status, {"error": {"message": "down"}})


def quota_error(*details):
    return errors.ClientError(429, {"error": {"code": 429, "details": list(details)}})


def items(n):
    return [SimpleNamespace(id=f"c{i}") for i in range(n)]


def parse(row):
    if row.get("bad"):
        raise ValueError
    return {"ok": row["id"]}


class Model:
    """Plays `script` in order, then answers every item it is given."""

    def __init__(self, *script):
        self.script = list(script)
        self.calls = []

    def __call__(self, part):
        self.calls.append([item.id for item in part])
        step = self.script.pop(0) if self.script else None
        if isinstance(step, Exception):
            raise step
        rows = [{"id": item.id} for item in part]
        return step or ModelReply(json.dumps({"items": rows}), input_tokens=10, output_tokens=2)


def run(model, n=4):
    return pipeline.run(items(n), model, parse)


def codes(rows):
    return [row.get("error") for row in rows.values()]


def test_reply_rows():
    sent = [
        {"id": "c0"},
        {"id": "c1", "bad": True},
        {"id": "c2"},
        {"id": "c2"},
        {"id": "other"},
        {"id": ["c3"]},
        "c3",
    ]
    rows, _ = run(Model(ModelReply(json.dumps({"items": sent}))))
    assert rows == {
        "c0": {"ok": "c0"},
        "c1": {"error": "invalid_model_reply"},
        "c2": {"error": "invalid_model_reply"},
        "c3": {"error": "invalid_model_reply"},
    }


@pytest.mark.parametrize(
    "text", ["", "no", "[]", "null", "{}", '{"items": {}}', "[" * 200_000], ids=range(7)
)
def test_reply_not_a_list(text):
    model = Model(ModelReply(text))
    assert codes(run(model)[0]) == ["invalid_model_reply"] * 4
    assert len(model.calls) == 1


@pytest.mark.parametrize(
    ("failure", "code", "status"),
    [
        (SLOW, "timeout", 504),
        (server_error(504), "timeout", 504),
        (server_error(500), "ai_unavailable", 503),
        (server_error(503), "ai_unavailable", 503),
    ],
)
def test_single_retry(failure, code, status):
    model = Model(failure)
    rows, usage = run(model)
    assert codes(rows) == [None] * 4
    assert model.calls == [["c0", "c1", "c2", "c3"]] * 2
    assert usage == {"input_tokens": 10, "output_tokens": 2}

    model = Model(failure, failure)
    with pytest.raises(AppError) as caught:
        run(model)
    assert (caught.value.code, caught.value.status) == (code, status)
    assert len(model.calls) == 2


@pytest.mark.parametrize(
    ("failure", "code"),
    [
        (httpx2.ConnectError("no"), "ai_unavailable"),
        (errors.ClientError(400, {}), "internal_error"),
        (RuntimeError("bug"), "internal_error"),
        (AppError("not_configured"), "not_configured"),
    ],
)
def test_no_retry(failure, code):
    model = Model(failure)
    with pytest.raises(AppError) as caught:
        run(model)
    assert caught.value.code == code
    assert len(model.calls) == 1


def test_429():
    def fail(*details):
        model = Model(quota_error(*details))
        with pytest.raises(AppError) as caught:
            run(model)
        assert len(model.calls) == 1
        return caught.value.code, caught.value.retry_after

    day = {"violations": [{"quotaId": "GenerateRequestsPerDayPerProjectPerModel-FreeTier"}]}
    minute = {"violations": [{"quotaId": "GenerateRequestsPerMinutePerProjectPerModel-FreeTier"}]}
    code, wait = fail(day, {"retryDelay": "31s"})
    assert code == "quota_exhausted" and 1 <= wait <= 86400 and wait != 31
    assert fail(minute, {"retryDelay": "30.2s"}) == ("rate_limited", 31)
    assert fail({"retryDelay": "0s"}) == ("rate_limited", 1)
    assert fail({"retryDelay": "999999s"}) == ("rate_limited", 86400)
    assert fail({"retryDelay": None}, {"violations": None}) == ("rate_limited", 60)
    assert fail() == ("rate_limited", 60)


def test_split():
    model = Model(CUT)
    rows, usage = run(model, 5)
    assert model.calls == [["c0", "c1", "c2", "c3", "c4"], ["c0", "c1", "c2"], ["c3", "c4"]]
    assert rows == {f"c{i}": {"ok": f"c{i}"} for i in range(5)}
    assert usage == {"input_tokens": 27, "output_tokens": 9}

    model = Model(CUT)
    assert codes(run(model, 1)[0]) == ["invalid_model_reply"]
    assert len(model.calls) == 1


def test_one_recovery_only():
    model = Model(SLOW, CUT)
    assert codes(run(model)[0]) == ["invalid_model_reply"] * 4
    assert len(model.calls) == 2

    model = Model(CUT, CUT)
    assert codes(run(model)[0]) == ["invalid_model_reply"] * 2 + [None] * 2
    assert len(model.calls) == 3


def test_half_failure():
    model = Model(CUT, SLOW)
    assert codes(run(model)[0]) == ["timeout"] * 2 + [None] * 2
    assert len(model.calls) == 3  # a half is not retried

    model = Model(CUT, None, quota_error())
    assert codes(run(model)[0]) == [None] * 2 + ["rate_limited"] * 2

    model = Model(CUT, SLOW, server_error())
    with pytest.raises(AppError) as caught:
        run(model)
    assert caught.value.code == "timeout"

    # After a 429 the other half is not sent.
    model = Model(CUT, quota_error({"retryDelay": "9s"}))
    with pytest.raises(AppError) as caught:
        run(model)
    assert (caught.value.code, caught.value.retry_after) == ("rate_limited", 9)
    assert len(model.calls) == 2


@pytest.mark.parametrize(
    "reply",
    [ModelReply("", "", blocked=True), ModelReply("", "MAX_TOKENS", blocked=True)]
    + [
        ModelReply("", reason)
        for reason in (
            "SAFETY",
            "PROHIBITED_CONTENT",
            "BLOCKLIST",
            "SPII",
            "RECITATION",
            "IMAGE_SAFETY",
            "IMAGE_PROHIBITED_CONTENT",
        )
    ],
)
def test_refused(reply):
    model = Model(reply)
    assert codes(run(model)[0]) == ["refused"] * 4
    assert len(model.calls) == 1


@pytest.mark.parametrize("reason", ["", "OTHER", "LANGUAGE", "MALFORMED_RESPONSE"])
def test_other_finish_reason(reason):
    good = json.dumps({"items": [{"id": "c0"}]})
    assert codes(run(Model(ModelReply(good, reason)), 1)[0]) == ["invalid_model_reply"]
