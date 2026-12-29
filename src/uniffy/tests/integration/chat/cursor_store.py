"""Read cursors on real services: temp tables in PostgreSQL, private dirty sets in Valkey."""

import pytest_asyncio
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine
from valkey.asyncio import Redis

from uniffy.core.types import generate_id
from uniffy.domains.chat.reads import cursors, flush, operations
from uniffy.domains.chat.reads.cursors import CURSOR_KEY
from uniffy.infrastructure.database.session import get_database_url
from uniffy.infrastructure.valkey.config import ValkeyConfig


@pytest_asyncio.fixture(loop_scope="session")
async def cursor_db():
    engine = create_async_engine(get_database_url())
    try:
        async with engine.connect() as connection:
            await connection.execute(
                text(
                    "CREATE TEMP TABLE chat_read_cursors "
                    "(LIKE public.chat_read_cursors INCLUDING ALL)"
                )
            )
            await connection.execute(
                text(
                    "CREATE TEMP TABLE chat_thread_read_cursors "
                    "(LIKE public.chat_thread_read_cursors INCLUDING ALL)"
                )
            )
            await connection.execute(
                text(
                    "CREATE TEMP TABLE chat_messages (id uuid, channel_id uuid, "
                    "created_at timestamptz, is_deleted boolean, root_id uuid, sender_id uuid, "
                    "sender_type text, mentioned_urns text[])"
                )
            )
            # The production roots index, so plans read the stand-in the way they read the table.
            await connection.execute(
                text(
                    "CREATE INDEX ON chat_messages (channel_id, created_at, id) "
                    "WHERE root_id IS NULL AND is_deleted = false"
                )
            )
            # The flush joins cursors to their parents; temp stand-ins keep the suite off real rows.
            await connection.execute(text("CREATE TEMP TABLE login_users (id uuid PRIMARY KEY)"))
            await connection.execute(text("CREATE TEMP TABLE chat_channels (id uuid PRIMARY KEY)"))
            await connection.execute(
                text("CREATE TEMP TABLE chat_threads (root_message_id uuid PRIMARY KEY)")
            )
            await connection.commit()
            yield connection
    finally:
        await engine.dispose()


_PARENT_INSERTS = {
    "users": text("INSERT INTO login_users (id) VALUES (:id)"),
    "channels": text("INSERT INTO chat_channels (id) VALUES (:id)"),
    "threads": text("INSERT INTO chat_threads (root_message_id) VALUES (:id)"),
}


async def live(connection, **ids) -> None:
    for kind, values in ids.items():
        for value in values:
            await connection.execute(_PARENT_INSERTS[kind], {"id": value})
    await connection.commit()


async def enforce_parent_keys(connection) -> None:
    """Give the temp cursor tables the production foreign keys, which LIKE does not copy."""
    for statement in (
        "ALTER TABLE chat_read_cursors ADD FOREIGN KEY (channel_id) "
        "REFERENCES chat_channels (id) ON DELETE CASCADE",
        "ALTER TABLE chat_read_cursors ADD FOREIGN KEY (user_id) "
        "REFERENCES login_users (id) ON DELETE CASCADE",
        "ALTER TABLE chat_thread_read_cursors ADD FOREIGN KEY (root_message_id) "
        "REFERENCES chat_threads (root_message_id) ON DELETE CASCADE",
        "ALTER TABLE chat_thread_read_cursors ADD FOREIGN KEY (user_id) "
        "REFERENCES login_users (id) ON DELETE CASCADE",
    ):
        await connection.execute(text(statement))
    await connection.commit()


@pytest_asyncio.fixture(loop_scope="session")
async def cursor_cache(monkeypatch):
    config = ValkeyConfig.from_env()
    client = Redis.from_url(config.to_url(), **config.to_ops_kwargs())
    dirty = f"chat:test_dirty_cursors:{generate_id()}"
    dirty_threads = f"{dirty}:threads"
    for module in (cursors, flush):
        monkeypatch.setattr(module, "DIRTY_CURSORS", dirty)
    for module in (flush, operations):
        monkeypatch.setattr(module, "DIRTY_THREAD_CURSORS", dirty_threads)
    monkeypatch.setattr(operations, "_get_valkey_client", lambda: client)
    keys = []

    def key(user, channel):
        value = CURSOR_KEY.format(user_id=user, channel_id=channel)
        keys.append(value)
        return value

    try:
        yield client, dirty, key
    finally:
        await client.delete(dirty, dirty_threads, *keys)
        await client.aclose()
