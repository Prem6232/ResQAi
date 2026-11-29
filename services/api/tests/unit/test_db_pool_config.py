from app.core.config import (
    Settings,
    is_cloud_pooler_url,
    normalize_asyncpg_url_and_connect_args,
    resolve_db_pool_settings,
)


def test_cloud_pooler_keeps_db_pool_small_for_supabase_session_limit():
    supabase_session = "postgresql+asyncpg://postgres.proj:pw@aws-0-ap-south-1.pooler.supabase.com:5432/postgres"
    supabase_tx = "postgresql+asyncpg://postgres.proj:pw@aws-0-ap-south-1.pooler.supabase.com:6543/postgres"

    assert is_cloud_pooler_url(supabase_session) is True
    assert is_cloud_pooler_url(supabase_tx) is True

    session_url, session_args = normalize_asyncpg_url_and_connect_args(supabase_session)
    tx_url, tx_args = normalize_asyncpg_url_and_connect_args(supabase_tx)
    assert ":6543/" in session_url
    assert ":6543/" in tx_url
    assert session_args["statement_cache_size"] == 0
    assert session_args["prepared_statement_cache_size"] == 0
    assert callable(session_args["prepared_statement_name_func"])
    assert tx_args["statement_cache_size"] == 0
    assert tx_args["prepared_statement_cache_size"] == 0
    assert session_args["ssl"] == "require"

    cfg = Settings(ENVIRONMENT="production", DATABASE_URL=supabase_session)
    pool_size, max_overflow = resolve_db_pool_settings(cfg)
    assert pool_size == 3
    assert max_overflow == 2
    assert pool_size + max_overflow <= 5
