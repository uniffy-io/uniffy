"""Subscriptions that name no login session go, and later ones cannot exist without one."""

from alembic import command
from alembic.config import Config
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from uniffy.infrastructure.database.schema import ALEMBIC_INI_PATH
from uniffy.infrastructure.database.session import get_database_url
from uniffy.tests.integration.internal.migrations.test_migration_run import (
    _execute,
    _insert_user,
    _migrate_to,
    _provision_to,
    _query,
    _run_alembic,
)

_COUNT = "SELECT count(*) FROM push_subscriptions"
_SESSION_COLUMN = (
    "SELECT is_nullable FROM information_schema.columns "
    "WHERE table_name = 'push_subscriptions' AND column_name = 'session_id'"
)
_UNIQUE = (
    "SELECT conname::text FROM pg_constraint "
    "WHERE conrelid = 'push_subscriptions'::regclass AND contype = 'u'"
)
_SUBSCRIBE = (
    "INSERT INTO push_subscriptions (user_id, endpoint, p256dh_key, auth_key, created_at) "
    "SELECT id, 'https://push.example.test/a', 'key', 'auth', now() FROM login_users"
)


async def test_unattributed_subscriptions_are_removed_and_the_change_reverts(
    scratch_database: str,
) -> None:
    await _provision_to(scratch_database, "148")
    engine = create_async_engine(get_database_url())
    try:
        async with AsyncSession(engine) as session:
            await _insert_user(session, username="reader", email="reader@example.test")
            await session.commit()
    finally:
        await engine.dispose()
    await _execute(_SUBSCRIBE)
    assert await _query(_COUNT) == [(1,)]

    await _migrate_to("149")

    assert await _query(_COUNT) == [(0,)]
    assert await _query(_SESSION_COLUMN) == [("NO",)]
    assert await _query(_UNIQUE) == [("uq_push_subscriptions_endpoint",)]

    config = Config(str(ALEMBIC_INI_PATH))
    config.attributes["configure_logger"] = False
    await _run_alembic(config, command.downgrade, "148")
    assert await _query(_SESSION_COLUMN) == []
    assert await _query(_UNIQUE) == [("uq_push_subscriptions_user_endpoint",)]
    await _execute(_SUBSCRIBE)
    assert await _query(_COUNT) == [(1,)]
