"""The real app over HTTP for Playwright: real SQL, fake sign-in and fake Gemini.

`POST /__test/reset` gives an empty library and a fresh fake Gemini. `POST /__test/ai` queues what
the fake Gemini does next, one entry per call. `GET /__test/ai` counts its calls.

Run from backend/: python -m tests.e2e_server. Listens on 127.0.0.1 only.
"""

import asyncio
import os

import uvicorn
from fastapi import Request

from app.ai.gemini import get_generate
from app.auth import get_token_verifier
from app.config import Settings, get_settings
from app.db import bearer_token, get_db
from app.main import app
from tests import pg
from tests.fakes import FakeGenerate, Queued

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


ai = {"generate": FakeGenerate()}
app.dependency_overrides = {
    get_settings: lambda: settings,
    get_token_verifier: lambda: pg.verify,
    get_db: db,
    get_generate: lambda: ai["generate"],
}


@app.post("/__test/reset")
def reset() -> dict[str, bool]:
    old, state["url"] = state["url"], pg.new_database()
    pg.drop_database(old)
    # A new one, so that a request still running from the last test cannot touch this one.
    ai["generate"] = FakeGenerate()
    return {"ok": True}


@app.post("/__test/ai")
def queue_ai(entry: Queued) -> dict[str, int]:
    ai["generate"].queue.append(entry)
    return count_ai()


@app.get("/__test/ai")
def count_ai() -> dict[str, int]:
    """`queued` entries are still unused. A test that expects an error wants 0 here."""
    return {"calls": len(ai["generate"].calls), "queued": len(ai["generate"].queue)}


@app.post("/api/__test/slow", include_in_schema=False)
async def slow(request: Request, seconds: float = 0) -> dict[str, int]:
    """Under /api/, so that it passes the site's rewrite."""
    size = len(await request.body())
    await asyncio.sleep(seconds)
    return {"bytes": size}


if __name__ == "__main__":
    port = int(os.environ.get("E2E_PORT", "8123"))
    # The default of 5 s can close a connection just as the site uses it again: a 500 now and then.
    uvicorn.run(app, host="127.0.0.1", port=port, timeout_keep_alive=120)
