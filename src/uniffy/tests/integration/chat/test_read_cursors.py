"""Exercise cursor ordering against PostgreSQL and Valkey."""

import asyncio
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from unittest.mock import AsyncMock

import pytest
import pytest_asyncio
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from valkey.asyncio import Redis

from uniffy.core.types import generate_id
from uniffy.domains.chat.reads import cursors, flush, operations
from uniffy.domains.chat.reads.cursors import (
    CURSOR_KEY,
    EPOCH,
    ChannelCursor,
    cache_cursor,
    clean_cursors,
    upsert_cursors,
    upsert_live_thread_cursors,
    warm_cursor,
)
from uniffy.domains.chat.reads.operations import ChatReadStateOperations
from uniffy.infrastructure.database.session import get_database_url
from uniffy.infrastructure.valkey.config import ValkeyConfig

pytestmark = pytest.mark.asyncio(loop_scope="session")
AT = datetime(2026, 9, 14, 10, tzinfo=UTC)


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
    monkeypatch.setattr(cursors, "DIRTY_CURSORS", dirty)
    monkeypatch.setattr(flush, "DIRTY_CURSORS", dirty)
    monkeypatch.setattr(operations, "_get_valkey_client", lambda: client)
    keys = []

    def key(user, channel):
        value = CURSOR_KEY.format(user_id=user, channel_id=channel)
        keys.append(value)
        return value

    try:
        yield client, dirty, key
    finally:
        await client.delete(dirty, *keys)
        await client.aclose()


async def test_rewind_counts_timestamp_ties_and_skips_own_deleted_and_replies(
    cursor_db,
    cursor_cache,
    monkeypatch,
):
    client, _, key = cursor_cache
    user, sender, channel, org = [generate_id() for _ in range(4)]
    ids = sorted(generate_id() for _ in range(6))
    key(user, channel)
    async with AsyncSession(bind=cursor_db) as session:
        for index, message_id in enumerate(ids):
            await session.execute(
                text(
                    "INSERT INTO chat_messages VALUES "
                    "(:id, :channel, :at, :deleted, :root, :sender, 'USER', :mentions)"
                ),
                {
                    "id": message_id,
                    "channel": channel,
                    "at": AT,
                    "deleted": index == 2,
                    "root": ids[0] if index == 3 else None,
                    "sender": user if index == 4 else sender,
                    "mentions": [f"urn:uniffy:content:USER:{user}"],
                },
            )
        ops = ChatReadStateOperations(session)
        monkeypatch.setattr(operations, "user_team_ids", AsyncMock(return_value=[]))
        await ops.mark_channel_unread(user, channel, ids[1])
        result = (await ops.get_unread_counts(user, org, [channel]))[channel]
        assert result["last_read_message_id"] == ids[0]
        assert result["unread_count"] == 2
        assert result["mention_count"] == 2
        assert result["first_unread_message_id"] == ids[1]
        await ops.mark_channel_unread(user, channel, ids[0])
        result = (await ops.get_unread_counts(user, org, [channel]))[channel]
        assert result["last_read_message_id"] is None
        assert result["unread_count"] == 3
        assert result["first_unread_message_id"] == ids[0]


async def test_first_unread_remains_exact_beyond_badge_cap(cursor_db, cursor_cache, monkeypatch):
    _, _, key = cursor_cache
    user, sender, channel, org = [generate_id() for _ in range(4)]
    ids = sorted(generate_id() for _ in range(150))
    key(user, channel)
    async with AsyncSession(bind=cursor_db) as session:
        await session.execute(
            text(
                "INSERT INTO chat_messages "
                "SELECT id, :channel, :at, false, NULL, :sender, 'USER', NULL "
                "FROM unnest(CAST(:ids AS uuid[])) AS id"
            ),
            {"channel": channel, "at": AT, "sender": sender, "ids": ids},
        )
        monkeypatch.setattr(operations, "user_team_ids", AsyncMock(return_value=[]))
        ops = ChatReadStateOperations(session)
        await ops.mark_channel_unread(user, channel, ids[1])
        result = (await ops.get_unread_counts(user, org, [channel]))[channel]
        assert result["unread_count"] == 100
        assert result["first_unread_message_id"] == ids[1]


async def test_mention_count_remains_exact_beyond_badge_cap(cursor_db, cursor_cache, monkeypatch):
    _, _, key = cursor_cache
    user, sender, channel, org = [generate_id() for _ in range(4)]
    ids = sorted(generate_id() for _ in range(150))
    mentioned = {ids[0], ids[120], ids[130], ids[140], ids[149]}
    key(user, channel)
    async with AsyncSession(bind=cursor_db) as session:
        for index, message_id in enumerate(ids):
            await session.execute(
                text(
                    "INSERT INTO chat_messages VALUES "
                    "(:id, :channel, :at, false, NULL, :sender, :type, :mentions)"
                ),
                {
                    "id": message_id,
                    "channel": channel,
                    "at": AT,
                    # The member's own mention and a SYSTEM row past the cap count for neither.
                    "sender": user if index == 140 else sender,
                    "type": "SYSTEM" if index == 130 else "USER",
                    "mentions": [f"urn:uniffy:content:USER:{user}"]
                    if message_id in mentioned
                    else None,
                },
            )
        monkeypatch.setattr(operations, "user_team_ids", AsyncMock(return_value=[]))
        result = (await ChatReadStateOperations(session).get_unread_counts(user, org, [channel]))[
            channel
        ]
        assert result["unread_count"] == 100
        assert result["mention_count"] == 3
        assert result["first_unread_message_id"] == ids[0]


async def test_latest_message_reads_one_root_per_channel(cursor_db, cursor_cache, monkeypatch):
    _, _, key = cursor_cache
    user, sender, busy, quiet, org = [generate_id() for _ in range(5)]
    ids = sorted(generate_id() for _ in range(3_000))
    older_tie, newest, deleted, reply = ids[-4], ids[-3], ids[-2], ids[-1]
    key(user, busy)
    key(user, quiet)
    async with AsyncSession(bind=cursor_db) as session:
        await session.execute(
            text(
                "INSERT INTO chat_messages "
                "SELECT id, :channel, CAST(:at AS timestamptz) + make_interval(secs => ord), false, "
                "NULL, :sender, 'USER', NULL "
                "FROM unnest(CAST(:ids AS uuid[])) WITH ORDINALITY AS m(id, ord)"
            ),
            {"channel": busy, "at": AT, "sender": sender, "ids": ids[:-4]},
        )
        last = AT.replace(hour=23)
        # The newest root ties on time with an older id; a deleted root and a reply are newer.
        await session.execute(
            text(
                "INSERT INTO chat_messages VALUES "
                "(:newest, :busy, :last, false, NULL, :sender, 'USER', NULL), "
                "(:older_tie, :busy, :last, false, NULL, :sender, 'USER', NULL), "
                "(:deleted, :busy, :later, true, NULL, :sender, 'USER', NULL), "
                "(:reply, :busy, :later, false, :newest, :sender, 'USER', NULL), "
                "(:quiet_reply, :quiet, :later, false, :newest, :sender, 'USER', NULL)"
            ),
            {
                "newest": newest,
                "older_tie": older_tie,
                "deleted": deleted,
                "reply": reply,
                "quiet_reply": generate_id(),
                "busy": busy,
                "quiet": quiet,
                "sender": sender,
                "last": last,
                "later": last.replace(minute=30),
            },
        )
        await session.execute(text("ANALYZE chat_messages"))
        monkeypatch.setattr(operations, "user_team_ids", AsyncMock(return_value=[]))
        ops = ChatReadStateOperations(session)
        statements = []
        execute = session.execute

        async def recording(statement, params=None, *args, **kwargs):
            statements.append((statement, params))
            return await execute(statement, params, *args, **kwargs)

        monkeypatch.setattr(session, "execute", recording)
        counts = await ops.get_unread_counts(user, org, [busy, quiet])
        monkeypatch.setattr(session, "execute", execute)

        assert counts[busy]["latest_message_id"] == newest
        assert counts[quiet]["latest_message_id"] is None
        (statement, params), *_ = [
            (statement, params)
            for statement, params in statements
            if "ORDER BY m.created_at DESC" in str(statement)
        ]
        plan = (
            await session.execute(
                text(f"EXPLAIN (ANALYZE, FORMAT JSON) {statement}"),
                params,
            )
        ).scalar_one()
        assert max(_rows_read(plan[0]["Plan"], "chat_messages")) <= 1


def _rows_read(node, relation):
    """Rows per loop of every node scanning the relation, so a full channel read shows up."""
    if node.get("Relation Name") == relation:
        yield node["Actual Rows"]
    for child in node.get("Plans", ()):
        yield from _rows_read(child, relation)


async def test_rewind_during_captured_flush_remains_dirty_and_survives_cache_miss(
    cursor_db,
    cursor_cache,
    monkeypatch,
):
    client, dirty, key = cursor_cache
    user, channel, message = [generate_id() for _ in range(3)]
    await live(cursor_db, users=[user], channels=[channel])
    cache_key = key(user, channel)
    captured, resume = asyncio.Event(), asyncio.Event()
    earlier = ChannelCursor(generate_id(), message, AT)
    await cache_cursor(client, user, channel, earlier)

    @asynccontextmanager
    async def paused_factory():
        captured.set()
        await resume.wait()
        async with AsyncSession(bind=cursor_db) as session:
            yield session

    @asynccontextmanager
    async def session_factory():
        async with AsyncSession(bind=cursor_db) as session:
            yield session

    task = asyncio.create_task(flush._flush_channel_cursors(client, paused_factory))
    try:
        await asyncio.wait_for(captured.wait(), 5)
        async with AsyncSession(bind=cursor_db) as session:
            ops = ChatReadStateOperations(session)
            monkeypatch.setattr(ops, "_preceding_message", AsyncMock(return_value=None))
            await ops.mark_channel_unread(user, channel, message)
        resume.set()
        await task
        assert await client.sismember(dirty, f"{user}:{channel}")
        assert ChannelCursor.decode(await client.get(cache_key)).message_id is None
        await flush._flush_channel_cursors(client, session_factory)
        assert not await client.sismember(dirty, f"{user}:{channel}")
        await client.delete(cache_key)
        async with AsyncSession(bind=cursor_db) as session:
            assert await ChatReadStateOperations(session).get_channel_read_cursor(user, channel) == (
                None,
                EPOCH,
            )
    finally:
        resume.set()
        await task


async def test_persisted_rewind_rejects_older_flush_snapshot(cursor_db):
    user, channel, message = [generate_id() for _ in range(3)]
    earlier = ChannelCursor(generate_id(), message, AT)
    rewind = ChannelCursor(generate_id(), None, EPOCH)
    async with AsyncSession(bind=cursor_db) as session:
        await session.execute(upsert_cursors([rewind.row(user, channel)]))
        await session.commit()
        await session.execute(upsert_cursors([earlier.row(user, channel)]))
        await session.commit()
        row = (
            await session.execute(
                text("SELECT last_read_message_id, last_read_at, revision FROM chat_read_cursors")
            )
        ).one()
        assert row[0] is None
        assert row[1].replace(tzinfo=UTC) == EPOCH
        assert row[2] == rewind.revision


async def test_existing_cursor_accepts_first_revision(cursor_db):
    user, channel, message = [generate_id() for _ in range(3)]
    rewind = ChannelCursor(generate_id(), None, EPOCH)
    async with AsyncSession(bind=cursor_db) as session:
        await session.execute(
            text(
                "INSERT INTO chat_read_cursors "
                "(user_id, channel_id, last_read_message_id, last_read_at) "
                "VALUES (:user, :channel, :message, :at)"
            ),
            {"user": user, "channel": channel, "message": message, "at": AT},
        )
        await session.execute(upsert_cursors([rewind.row(user, channel)]))
        await session.commit()
        row = (
            await session.execute(
                text("SELECT last_read_message_id, revision FROM chat_read_cursors")
            )
        ).one()
        assert tuple(row) == (None, rewind.revision)


async def test_cache_warm_and_out_of_order_write_preserve_latest_mutation(cursor_cache):
    client, dirty, key = cursor_cache
    user, channel, message = [generate_id() for _ in range(3)]
    cache_key = key(user, channel)
    earlier = ChannelCursor(generate_id(), message, AT)
    rewind = ChannelCursor(generate_id(), None, EPOCH)
    await cache_cursor(client, user, channel, rewind)
    await warm_cursor(client, user, channel, earlier)
    await cache_cursor(client, user, channel, earlier)
    await clean_cursors(client, [(cache_key, earlier.encode(), f"{user}:{channel}")])
    assert ChannelCursor.decode(await client.get(cache_key)) == rewind
    assert await client.sismember(dirty, f"{user}:{channel}")


async def test_failed_flush_retains_pending_cursor(cursor_cache):
    client, dirty, key = cursor_cache
    user, channel, message = [generate_id() for _ in range(3)]
    key(user, channel)
    await cache_cursor(client, user, channel, ChannelCursor(generate_id(), message, AT))

    @asynccontextmanager
    async def unavailable_database():
        raise RuntimeError("database unavailable")
        yield

    assert await flush._flush_channel_cursors(client, unavailable_database) == 0
    assert await client.sismember(dirty, f"{user}:{channel}")


async def test_flush_skips_cursors_of_deleted_parents_and_persists_the_rest(
    cursor_db, cursor_cache
):
    client, dirty, key = cursor_cache
    user, gone_user, channel, gone_channel, message = [generate_id() for _ in range(5)]
    await live(cursor_db, users=[user], channels=[channel])
    await enforce_parent_keys(cursor_db)
    for member, room in ((user, channel), (user, gone_channel), (gone_user, channel)):
        key(member, room)
        await cache_cursor(client, member, room, ChannelCursor(generate_id(), message, AT))

    @asynccontextmanager
    async def session_factory():
        async with AsyncSession(bind=cursor_db) as session:
            yield session

    await flush._flush_channel_cursors(client, session_factory)

    async with AsyncSession(bind=cursor_db) as session:
        persisted = (
            await session.execute(text("SELECT user_id, channel_id FROM chat_read_cursors"))
        ).all()
    assert [tuple(row) for row in persisted] == [(user, channel)]
    assert not await client.smembers(dirty)


async def test_thread_cursor_batch_skips_deleted_parents(cursor_db):
    user, gone_user, thread, gone_thread = [generate_id() for _ in range(4)]
    await live(cursor_db, users=[user], threads=[thread])
    await enforce_parent_keys(cursor_db)
    rows = [
        {"root_message_id": root, "user_id": member, "last_read_at": AT}
        for member, root in ((user, thread), (user, gone_thread), (gone_user, thread))
    ]
    async with AsyncSession(bind=cursor_db) as session:
        await session.execute(upsert_live_thread_cursors(rows))
        await session.commit()
        persisted = (
            await session.execute(
                text(
                    "SELECT user_id, root_message_id, last_read_at, unread_mentions "
                    "FROM chat_thread_read_cursors"
                )
            )
        ).all()
    assert [tuple(row) for row in persisted] == [(user, thread, AT, 0)]


@pytest.mark.parametrize("later_write", [False, True])
async def test_database_fallback_reconciles_surviving_cache(
    cursor_db, cursor_cache, monkeypatch, later_write
):
    client, _, key = cursor_cache
    user, channel, message = [generate_id() for _ in range(3)]
    await live(cursor_db, users=[user], channels=[channel])
    cache_key = key(user, channel)
    earlier = ChannelCursor(generate_id(), message, AT)
    await cache_cursor(client, user, channel, earlier)
    monkeypatch.setattr(operations, "cache_cursor", AsyncMock(side_effect=TimeoutError))

    @asynccontextmanager
    async def session_factory():
        async with AsyncSession(bind=cursor_db) as session:
            yield session

    async with AsyncSession(bind=cursor_db) as session:
        ops = ChatReadStateOperations(session)
        monkeypatch.setattr(ops, "_preceding_message", AsyncMock(return_value=None))
        await ops.mark_channel_unread(user, channel, message)
        assert await ops.get_channel_read_cursor(user, channel) == (None, EPOCH)
    assert ChannelCursor.decode(await client.get(cache_key)) == earlier
    latest = ChannelCursor(generate_id(), message, AT)
    if later_write:
        await cache_cursor(client, user, channel, latest)
    assert await flush.reconcile_channel_cursors(client, session_factory) == 1
    async with AsyncSession(bind=cursor_db) as session:
        assert await ChatReadStateOperations(session).get_channel_read_cursor(user, channel) == (
            (message, AT) if later_write else (None, EPOCH)
        )
        assert not (
            await session.execute(text("SELECT needs_cache_refresh FROM chat_read_cursors"))
        ).scalar_one()
    await flush._flush_channel_cursors(client, session_factory)
    await client.delete(cache_key)
    async with AsyncSession(bind=cursor_db) as session:
        assert await ChatReadStateOperations(session).get_channel_read_cursor(user, channel) == (
            (message, AT) if later_write else (None, EPOCH)
        )


async def test_failed_reconciliation_retains_database_intent(cursor_db, cursor_cache, monkeypatch):
    client, _, key = cursor_cache
    user, channel = generate_id(), generate_id()
    key(user, channel)
    row = ChannelCursor(generate_id(), None, EPOCH).row(user, channel)
    row["needs_cache_refresh"] = True
    async with AsyncSession(bind=cursor_db) as session:
        await session.execute(upsert_cursors([row]))
        await session.commit()
    monkeypatch.setattr(flush, "cache_cursor", AsyncMock(side_effect=TimeoutError))

    @asynccontextmanager
    async def session_factory():
        async with AsyncSession(bind=cursor_db) as session:
            yield session

    assert await flush.reconcile_channel_cursors(client, session_factory) == 0
    async with AsyncSession(bind=cursor_db) as session:
        assert (
            await session.execute(text("SELECT needs_cache_refresh FROM chat_read_cursors"))
        ).scalar_one()
