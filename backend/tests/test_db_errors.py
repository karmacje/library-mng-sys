import pytest

from app.db import SupabaseDb, map_error
from app.errors import AppError


@pytest.mark.parametrize(
    ("state", "code", "status"),
    [
        ("LK002", "not_found", 404),
        ("LK003", "genre_in_use", 409),
        ("LK004", "invalid_input", 422),
        ("23505", "invalid_input", 422),
        ("23514", "invalid_input", 422),
        ("22023", "invalid_input", 422),
        ("22P02", "invalid_input", 422),
        ("42501", "unauthenticated", 403),
        ("PGRST301", "unauthenticated", 401),
        ("PGRST303", "unauthenticated", 401),
        ("57014", "database_unavailable", 503),
        (None, "database_unavailable", 503),
    ],
)
def test_mapping(state, code, status):
    error = map_error(state, "private detail")
    assert (error.code, error.status) == (code, status)
    assert "private" not in str(error.envelope("x"))


def test_duplicate_lists_items():
    assert map_error("LK001", '[{"receipt": "r"}]').items == [{"receipt": "r"}]


def test_supabase_unreachable(settings):
    with pytest.raises(AppError) as raised:
        SupabaseDb(settings, None).rpc("get_taxonomy")
    assert raised.value.code == "database_unavailable"


def test_supabase_not_configured(settings):
    settings.supabase_url = None
    with pytest.raises(AppError) as raised:
        SupabaseDb(settings, None)
    assert raised.value.code == "not_configured"
