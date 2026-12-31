"""Threads that predate the root sender column take it from their root message."""

from alembic import command
from alembic.config import Config
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from uniffy.core.models.chat.channel import ChannelType
from uniffy.core.types import generate_id
from uniffy.infrastructure.database.schema import ALEMBIC_INI_PATH
from uniffy.infrastructure.database.session import get_database_url
from uniffy.tests.integration.internal.migrations.test_migration_run import (
    _insert_chat_channel,
    _insert_organization,
    _insert_user,
    _migrate_to,
    _provision_to,
    _query,
    _run_alembic,
)

_COLUMN = (
    "SELECT is_nullable FROM information_schema.columns "
    "WHERE table_name = 'chat_threads' AND column_name = 'root_sender_id'"
)


async def test_existing_threads_take_the_sender_of_their_root(scratch_database: str) -> None:
    await _provision_to(scratch_database, "146")
    engine = create_async_engine(get_database_url())
    root_id = generate_id()
    try:
        async with AsyncSession(engine, expire_on_commit=False) as session:
            user_id = await _insert_user(session, username="author", email="author@example.test")
            await session.flush()
            org_id = await _insert_organization(session, name="Threads", slug="threads")
            channel_id = await _insert_chat_channel(
                session,
                organization_id=org_id,
                owner_id=user_id,
                name="general",
                channel_type=ChannelType.PUBLIC,
            )
            await session.execute(
                text(
                    "INSERT INTO chat_messages (id, channel_id, sender_id, sender_type, content) "
                    "VALUES (:id, :channel, :sender, 'USER', 'root')"
                ),
                {"id": root_id, "channel": channel_id, "sender": user_id},
            )
            await session.execute(
                text("INSERT INTO chat_threads (root_message_id, channel_id) VALUES (:id, :ch)"),
                {"id": root_id, "ch": channel_id},
            )
            await session.commit()
    finally:
        await engine.dispose()

    await _migrate_to("147")

    assert await _query("SELECT root_message_id::text, root_sender_id::text FROM chat_threads") == [
        (str(root_id), str(user_id))
    ]
    assert await _query(_COLUMN) == [("NO",)]

    config = Config(str(ALEMBIC_INI_PATH))
    config.attributes["configure_logger"] = False
    await _run_alembic(config, command.downgrade, "146")
    assert await _query(_COLUMN) == []
