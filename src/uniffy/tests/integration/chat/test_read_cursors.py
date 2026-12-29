"""Exercise cursor ordering against PostgreSQL and Valkey."""

from datetime import UTC, datetime
from unittest.mock import AsyncMock

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.types import generate_id
from uniffy.domains.chat.reads import operations
from uniffy.domains.chat.reads.cursors import (
    EPOCH,
    ChannelCursor,
    cache_cursor,
    clean_cursors,
    upsert_cursors,
    warm_cursors,
)
from uniffy.domains.chat.reads.operations import ChatReadStateOperations

pytestmark = pytest.mark.asyncio(loop_scope="session")
AT = datetime(2026, 9, 14, 10, tzinfo=UTC)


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


async def test_latest_message_skips_deleted_roots_and_replies_and_breaks_ties_by_id(
    cursor_db, cursor_cache, monkeypatch
):
    _, _, key = cursor_cache
    user, sender, busy, quiet, org = [generate_id() for _ in range(5)]
    ids = sorted(generate_id() for _ in range(10))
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
        monkeypatch.setattr(operations, "user_team_ids", AsyncMock(return_value=[]))
        counts = await ChatReadStateOperations(session).get_unread_counts(user, org, [busy, quiet])

        assert counts[busy]["latest_message_id"] == newest
        assert counts[quiet]["latest_message_id"] is None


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
    await warm_cursors(client, user, {channel: earlier})
    await cache_cursor(client, user, channel, earlier)
    await clean_cursors(client, dirty, [(cache_key, earlier.encode(), f"{user}:{channel}")])
    assert ChannelCursor.decode(await client.get(cache_key)) == rewind
    assert await client.sismember(dirty, f"{user}:{channel}")


async def test_a_cold_cache_warms_every_channel_in_one_round_trip(
    cursor_db, cursor_cache, monkeypatch
):
    client, dirty, key = cursor_cache
    user, message = generate_id(), generate_id()
    saved = {generate_id(): ChannelCursor(generate_id(), message, AT) for _ in range(3)}
    keys = {channel: key(user, channel) for channel in saved}
    single_commands = AsyncMock(wraps=client.execute_command)
    monkeypatch.setattr(client, "execute_command", single_commands)
    async with AsyncSession(bind=cursor_db) as session:
        await session.execute(
            upsert_cursors([cursor.row(user, channel) for channel, cursor in saved.items()])
        )
        await session.commit()
        read = await ChatReadStateOperations(session)._channel_cursors(user, list(saved))
    assert read == saved
    # Only the lookup went out on its own; the three writes shared a pipeline.
    assert [call.args[0] for call in single_commands.await_args_list] == ["MGET"]
    for channel, cursor in saved.items():
        assert ChannelCursor.decode(await client.get(keys[channel])) == cursor
    # A warmed cursor came from PostgreSQL, so there is nothing to flush.
    assert not await client.exists(dirty)
