"""The real app over HTTP for Playwright: real SQL, fake sign-in and fake Gemini.

Run from backend/: python -m tests.e2e_server. Listens on 127.0.0.1 only.
"""

import os

import uvicorn
from fastapi import Request

from app.ai.gemini import get_generate
from app.auth import get_token_verifier
from app.config import Settings, get_settings
from app.db import bearer_token, get_db
from app.main import app
from tests import pg
from tests.fakes import FakeGenerate

state = {"url": pg.new_database()}
settings = Settings(
    _env_file=None,
    gemini_api_key="test-gemini-key",
    supabase_url="http://127.0.0.1:9",
    supabase_publishable_key="test-publishable-key",
    supabase_secret_key="test-secret-key",
    demo_ip_salt="test-salt",
    demo_visitor_daily_cap=2,
    demo_total_daily_cap=25,
)


def db(request: Request) -> pg.PgDb:
    return pg.PgDb(state["url"], bearer_token(request))


generate = FakeGenerate()
app.dependency_overrides = {
    get_settings: lambda: settings,
    get_token_verifier: lambda: pg.verify,
    get_db: db,
    get_generate: lambda: generate,
}


@app.post("/__test/reset")
def reset() -> dict[str, bool]:
    old, state["url"] = state["url"], pg.new_database()
    pg.drop_database(old)
    return {"ok": True}


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=int(os.environ.get("E2E_PORT", "8123")))
