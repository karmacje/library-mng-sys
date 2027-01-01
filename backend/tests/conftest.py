import socket
from collections.abc import Callable, Iterator

import psycopg
import pytest
from fastapi.testclient import TestClient

from app.ai.gemini import get_generate
from app.auth import get_token_verifier
from app.config import Settings, get_settings
from app.db import bearer_token, get_db
from app.main import app
from tests import pg
from tests.fakes import FakeGenerate

OWNER_HEADERS = {"Authorization": f"Bearer {pg.OWNER_TOKEN}"}
STRANGER_HEADERS = {"Authorization": f"Bearer {pg.STRANGER_TOKEN}"}


@pytest.fixture(autouse=True)
def no_live_calls(monkeypatch):
    real = socket.socket.connect

    def connect(self, address):
        if isinstance(address, tuple) and address[0] not in ("127.0.0.1", "::1"):
            raise AssertionError("A test tried to reach the network")
        return real(self, address)

    monkeypatch.setattr(socket.socket, "connect", connect)


@pytest.fixture
def settings() -> Settings:
    """Change a value on this object to change it for the app."""
    return Settings(
        _env_file=None,
        gemini_api_key="test-gemini-key",
        gemini_model="gemini-test",
        supabase_url="http://127.0.0.1:9",
        supabase_publishable_key="test-publishable-key",
        supabase_secret_key="test-secret-key",
        demo_ip_salt="test-salt",
        demo_visitor_daily_cap=2,
        demo_total_daily_cap=25,
    )


@pytest.fixture
def db_url() -> Iterator[str]:
    """A fresh database with every migration applied and one owner."""
    url = pg.new_database()
    yield url
    pg.drop_database(url)


@pytest.fixture
def admin(db_url) -> Iterator[psycopg.Connection]:
    """A superuser connection, for arranging and checking rows."""
    with psycopg.connect(db_url, autocommit=True) as conn:
        yield conn


@pytest.fixture
def owner_db(db_url) -> pg.PgDb:
    return pg.PgDb(db_url, pg.OWNER_TOKEN)


@pytest.fixture
def anon_db(db_url) -> pg.PgDb:
    return pg.PgDb(db_url, None)


@pytest.fixture
def generate() -> FakeGenerate:
    return FakeGenerate()


@pytest.fixture
def make_client(settings, db_url, generate) -> Iterator[Callable[..., TestClient]]:
    app.dependency_overrides = {
        get_settings: lambda: settings,
        get_token_verifier: lambda: pg.verify,
        get_db: _pg_db(db_url),
        get_generate: lambda: generate,
    }
    yield lambda headers=None: TestClient(app, headers=headers, raise_server_exceptions=False)
    app.dependency_overrides = {}


def _pg_db(url: str):
    from fastapi import Request

    def db(request: Request) -> pg.PgDb:
        return pg.PgDb(url, bearer_token(request))

    return db


@pytest.fixture
def demo(make_client) -> TestClient:
    return make_client()


@pytest.fixture
def owner(make_client) -> TestClient:
    return make_client(OWNER_HEADERS)


@pytest.fixture
def stranger(make_client) -> TestClient:
    return make_client(STRANGER_HEADERS)
