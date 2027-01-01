import logging
import re
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Annotated

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec, rsa
from fastapi import Depends, FastAPI
from fastapi.routing import iter_route_contexts
from fastapi.testclient import TestClient

from app import auth, main
from app.auth import Caller, get_caller, get_token_verifier, require_owner
from app.db import SupabaseDb, get_db
from app.errors import AppError
from tests import pg
from tests.conftest import OWNER_HEADERS, STRANGER_HEADERS

DEMO_ROUTES = {"POST /api/extract", "POST /api/classify", "GET /api/taxonomy"}


def api_routes() -> list[str]:
    """Every real /api route, including those of routers added later."""
    return sorted(
        f"{method} {route.path}"
        for route in iter_route_contexts(main.app.routes)
        if (route.path or "").startswith("/api")
        for method in route.methods or ()
    )


def send(client: TestClient, route: str) -> httpx.Response:
    method, path = route.split(" ", 1)
    return client.request(method, re.sub(r"{[^}]+}", pg.LIBRARY, path))


def outcome(response: httpx.Response) -> tuple[int, str]:
    return response.status_code, response.json()["error"]["code"]


@pytest.fixture
def client(make_client) -> TestClient:
    """One endpoint per access rule, behind the app's own handlers and test doubles."""
    make_client()
    app = FastAPI()
    app.add_middleware(main.RequestMiddleware)
    app.exception_handlers.update(main.app.exception_handlers)
    app.dependency_overrides = main.app.dependency_overrides

    @app.get("/anyone")
    def anyone(caller: Annotated[Caller, Depends(get_caller)]) -> dict:
        return {"role": caller.role, "user_id": caller.user_id}

    @app.get("/owner")
    def owner(caller: Annotated[Caller, Depends(require_owner)]) -> dict:
        return {"role": caller.role, "user_id": caller.user_id}

    return TestClient(app, raise_server_exceptions=False)


def test_no_header_is_demo(client):
    assert client.get("/anyone").json() == {"role": "demo", "user_id": None}
    assert outcome(client.get("/owner")) == (401, "unauthenticated")


def test_owner(client):
    for path in ("/anyone", "/owner"):
        reply = client.get(path, headers=OWNER_HEADERS).json()
        assert reply == {"role": "owner", "user_id": pg.OWNER}


@pytest.mark.parametrize("path", ["/anyone", "/owner"])
@pytest.mark.parametrize(
    "header",
    ["", " ", "Basic x", "Bearer", "Bearer ", "Bearer garbage", "owner-token", "Bearerowner-token"],
)
def test_bad_token_never_demo(client, path, header):
    response = client.get(path, headers={"Authorization": header})
    assert outcome(response) == (401, "unauthenticated")


def test_routes_are_found():
    """Guards the tests below: with no routes they would all be skipped."""
    assert {"GET /api/books", "DELETE /api/books/{id}", "POST /api/extract"} <= set(api_routes())


@pytest.mark.parametrize("route", api_routes())
def test_bad_token_on_every_route(make_client, route):
    for header in ("", "Basic x", "Bearer ", "Bearer garbage"):
        response = send(make_client({"Authorization": header}), route)
        assert outcome(response) == (401, "unauthenticated")


@pytest.mark.parametrize(
    "claims",
    [
        {},
        {"role": "authenticated"},
        {"sub": "not-a-uuid", "role": "authenticated"},
        {"sub": None, "role": "authenticated"},
        {"sub": 7, "role": "authenticated"},
        {"sub": pg.OWNER},
        {"sub": pg.OWNER, "role": "anon"},
        {"sub": pg.OWNER, "role": "service_role"},
    ],
)
def test_claims_are_checked(client, claims):
    client.app.dependency_overrides[get_token_verifier] = lambda: lambda token: claims
    response = client.get("/anyone", headers=OWNER_HEADERS)
    assert outcome(response) == (401, "unauthenticated")


def test_not_owner(client):
    for path in ("/anyone", "/owner"):
        response = client.get(path, headers=STRANGER_HEADERS)
        assert outcome(response) == (403, "unauthenticated")


@pytest.mark.parametrize(
    ("status", "body", "expected"),
    [
        (200, "null", (403, "unauthenticated")),
        (200, "<html>", (503, "database_unavailable")),
        (200, '{"a": 1}', (503, "database_unavailable")),
        (502, "<html>", (503, "database_unavailable")),
        (401, '{"code": "PGRST301", "message": "x"}', (401, "unauthenticated")),
    ],
)
def test_membership_fails_closed(client, settings, monkeypatch, status, body, expected):
    def reply(request, **options):
        assert request.headers["authorization"] == OWNER_HEADERS["Authorization"]
        return httpx.Response(status, text=body, request=request)

    db = SupabaseDb(settings, pg.OWNER_TOKEN)
    client.app.dependency_overrides[get_db] = lambda: db
    monkeypatch.setattr(db._caller.postgrest.session, "send", reply)
    assert outcome(client.get("/anyone", headers=OWNER_HEADERS)) == expected


@pytest.mark.parametrize("route", api_routes())
def test_not_owner_on_every_route(stranger, route):
    assert outcome(send(stranger, route)) == (403, "unauthenticated")


@pytest.mark.parametrize("route", [r for r in api_routes() if r not in DEMO_ROUTES])
def test_owner_only_routes(demo, route):
    assert outcome(send(demo, route)) == (401, "unauthenticated")


# The real verifier, with a stand-in for Supabase's auth server.

KEY = ec.generate_private_key(ec.SECP256R1())
OTHER_KEY = ec.generate_private_key(ec.SECP256R1())


def signed(key=KEY, alg="ES256", kid: str | None = "key-1", **claims) -> str:
    claims = {"sub": pg.OWNER, "role": "authenticated", "exp": int(time.time()) + 60, **claims}
    return jwt.encode(claims, key, alg, headers={"kid": kid} if kid else None)


class AuthServer:
    """Serves the public keys. `reply` replaces that with a response or an exception."""

    def __init__(self) -> None:
        self.paths: list[str] = []
        self.reply: httpx.Response | Exception | None = None

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.paths.append(request.url.path)
        if isinstance(self.reply, Exception):
            raise self.reply
        jwk = jwt.algorithms.ECAlgorithm.to_jwk(KEY.public_key(), as_dict=True)
        return self.reply or httpx.Response(200, json={"keys": [{**jwk, "kid": "key-1"}]})


@pytest.fixture
def auth_server(settings, monkeypatch):
    auth._auth_client.cache_clear()
    server = AuthServer()
    client = auth._auth_client(
        settings.supabase_url, settings.supabase_publishable_key.get_secret_value()
    )
    monkeypatch.setattr(
        client.auth, "_http_client", httpx.Client(transport=httpx.MockTransport(server))
    )
    yield server
    auth._auth_client.cache_clear()


def refusal(settings, token: str) -> tuple[str, int]:
    with pytest.raises(AppError) as raised:
        get_token_verifier(settings)(token)
    return raised.value.code, raised.value.status


def test_real_verifier_signature(settings, auth_server):
    good = signed()
    for _ in range(2):
        claims = get_token_verifier(settings)(good)
        assert (claims["sub"], claims["role"]) == (pg.OWNER, "authenticated")
    assert auth_server.paths == ["/auth/v1/.well-known/jwks.json"]  # once: the keys are cached

    head, body, signature = good.split(".")
    changed = ("A" if signature[9] != "A" else "B").join((signature[:9], signature[10:]))
    other_user = signed(sub=pg.STRANGER).split(".")[1]
    rsa_key = rsa.generate_private_key(65537, 2048)
    none = jwt.encode({"sub": pg.OWNER, "exp": 2**40}, None, "none", headers={"kid": "key-1"})
    for token in (
        signed(OTHER_KEY),
        signed(OTHER_KEY, kid="unknown"),
        signed(rsa_key, "RS256"),
        f"{head}.{body}.{changed}",
        f"{head}.{other_user}.{signature}",
        f"{head}.{body}.",
        none,
    ):
        assert refusal(settings, token) == ("unauthenticated", 401)


def test_expired_and_garbage(settings, auth_server):
    for token in (signed(exp=int(time.time()) - 1), "garbage", "a.b.c", "é.é.é", "..", "a b"):
        assert refusal(settings, token) == ("unauthenticated", 401)


def test_legacy_token_is_checked_by_supabase(settings, auth_server):
    token = signed("x" * 32, "HS256", kid=None)
    auth_server.reply = httpx.Response(403, json={"code": "bad_jwt", "msg": "private-text"})
    assert refusal(settings, token) == ("unauthenticated", 401)
    now = "2027-01-01T00:00:00Z"
    user = {"id": pg.OWNER, "aud": "authenticated", "created_at": now}
    auth_server.reply = httpx.Response(200, json={**user, "app_metadata": {}, "user_metadata": {}})
    assert get_token_verifier(settings)(token)["sub"] == pg.OWNER
    assert auth_server.paths == ["/auth/v1/user"] * 2


@pytest.mark.parametrize(
    "reply",
    [
        httpx.ConnectError("private-text"),
        httpx.ReadTimeout("private-text"),
        httpx.Response(500, json={"msg": "private-text"}),
        httpx.Response(500, text="private-text"),
        httpx.Response(503, text="private-text"),
    ],
)
@pytest.mark.parametrize("legacy", [False, True])
def test_auth_unavailable(client, settings, auth_server, caplog, reply, legacy):
    del client.app.dependency_overrides[get_token_verifier]
    auth_server.reply = reply
    token = signed("x" * 32, "HS256", kid=None) if legacy else signed()
    with caplog.at_level(logging.DEBUG):
        response = client.get("/anyone", headers={"Authorization": f"Bearer {token}"})
    assert outcome(response) == (503, "database_unavailable")
    seen = response.text + caplog.text
    assert "private-text" not in seen and token not in seen


def test_one_client_per_process(settings, monkeypatch):
    built = []

    class Client:
        def __init__(self, *args):
            built.append(args)
            time.sleep(0.05)
            self.auth = self

        def get_claims(self, token):
            return {"claims": {}}

    monkeypatch.setattr(auth, "create_client", Client)
    auth._auth_client.cache_clear()
    with ThreadPoolExecutor(20) as pool:
        list(pool.map(get_token_verifier(settings), ["token"] * 20))
    auth._auth_client.cache_clear()
    assert len(built) == 1


@pytest.mark.parametrize("token", [signed(OTHER_KEY), signed(exp=1)])
def test_no_token_in_logs(client, auth_server, caplog, token):
    del client.app.dependency_overrides[get_token_verifier]
    with caplog.at_level(logging.DEBUG):
        response = client.get("/anyone", headers={"Authorization": f"Bearer {token}"})
    assert outcome(response) == (401, "unauthenticated")
    assert token not in response.text + caplog.text + repr(Caller("owner", "x", token))


@pytest.mark.parametrize("name", ["supabase_url", "supabase_publishable_key"])
def test_not_configured(settings, name):
    setattr(settings, name, None)
    assert refusal(settings, signed()) == ("not_configured", 503)


@pytest.mark.parametrize("url", ["not-a-url", "http://[bad"])
def test_wrong_supabase_url(settings, url):
    settings.supabase_url = url
    assert refusal(settings, signed()) == ("not_configured", 503)
