from fastapi.testclient import TestClient

from app.config import Settings
from app.main import app


def test_health():
    response = TestClient(app).get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_settings_need_no_secrets(monkeypatch):
    for name in Settings.model_fields:
        monkeypatch.delenv(name.upper(), raising=False)
    settings = Settings(_env_file=None)
    assert settings.gemini_api_key is None
    assert (settings.demo_visitor_daily_cap, settings.demo_total_daily_cap) == (2, 25)
