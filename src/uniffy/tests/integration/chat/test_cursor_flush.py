"""The scheduled flush saves every waiting read cursor and never forgets one it has not saved."""

import asyncio
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock
from uuid import UUID

import pytest
import pytest_asyncio
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.types import generate_id
from uniffy.domains.chat.reads import flush, operations
from uniffy.domains.chat.reads.cursors import (
    CURSOR_KEY,
    EPOCH,
    THREAD_CURSOR_KEY,
    ChannelCursor,
    cache_cursor,
    upsert_cursors,
    upsert_live_thread_cursors,
)
from uniffy.domains.chat.reads.operations import ChatReadStateOperations
from uniffy.tests.integration.chat.cursor_store import enforce_parent_keys, live

pytestmark = pytest.mark.asyncio(loop_scope="session")
AT = datetime(2026, 9, 14, 10, tzinfo=UTC)


def sessions(connection):
    @asynccontextmanager
    async def factory():
        async with AsyncSession(bind=connection) as session:
            yield session

    return factory


@asynccontextmanager
async def unavailable_database():
    raise RuntimeError("database unavailable")
    yield


class StalledClient:
    """The real client, except that one command never answers."""

    def __init__(self, client, command: str) -> None:
        self._client = client
        self._command = command

    def __getattr__(self, name: str):
        if name == self._command:
            return self._never
        return getattr(self._client, name)

    async def _never(self, *args, **kwargs) -> None:
        await asyncio.Event().wait()


class Readers:
    """People reading channels, or threads, and what the flush made of it."""

    def __init__(self, connection, client, *, threads: bool) -> None:
        self.connection = connection
        self.client = client
        self.threads = threads
        self.dirty = flush.DIRTY_THREAD_CURSORS if threads else flush.DIRTY_CURSORS
        self.table = "chat_thread_read_cursors" if threads else "chat_read_cursors"
        self.target_column = "root_message_id" if threads else "channel_id"
        self.cache_keys: list[str] = []

    async def seed(self, count: int) -> list[tuple[UUID, UUID]]:
        pairs = [(generate_id(), generate_id()) for _ in range(count)]
        targets = [target for _, target in pairs]
        parents = {"threads": targets} if self.threads else {"channels": targets}
        await live(self.connection, users=[user for user, _ in pairs], **parents)
        for pair in pairs:
            self.cache_keys.append(self.cache_key(*pair))
            await self.read(*pair)
        return pairs

    def cache_key(self, user: UUID, target: UUID) -> str:
        if self.threads:
            return THREAD_CURSOR_KEY.format(user_id=user, root_message_id=target)
        return CURSOR_KEY.format(user_id=user, channel_id=target)

    async def read(self, user: UUID, target: UUID) -> None:
        async with AsyncSession(bind=self.connection) as session:
            reads = ChatReadStateOperations(session)
            if self.threads:
                await reads.mark_thread_read(user, target)
            else:
                await reads.mark_channel_read(user, target, generate_id())

    async def read_at(self, user: UUID, target: UUID) -> datetime:
        raw = await self.client.get(self.cache_key(user, target))
        return datetime.fromisoformat(raw) if self.threads else ChannelCursor.decode(raw).read_at

    async def waiting(self) -> set[str]:
        return set(await self.client.smembers(self.dirty))

    async def saved(self) -> dict[tuple[UUID, UUID], datetime]:
        async with AsyncSession(bind=self.connection) as session:
            rows = await session.execute(
                text(f"SELECT user_id, {self.target_column}, last_read_at FROM {self.table}")
            )
            return {(user, target): read_at for user, target, read_at in rows}

    async def flush(self, *, client=None, session_factory=None) -> int:
        run = flush._flush_thread_cursors if self.threads else flush._flush_channel_cursors
        return await run(client or self.client, session_factory or sessions(self.connection))


@pytest_asyncio.fixture(params=[False, True], ids=["channels", "threads"], loop_scope="session")
async def readers(request, cursor_db, cursor_cache):
    client, _, _ = cursor_cache
    group = Readers(cursor_db, client, threads=request.param)
    yield group
    if group.cache_keys:
        await client.delete(*group.cache_keys)


async def test_reading_on_during_a_flush_is_saved_by_the_next_one(readers):
    [reader] = await readers.seed(1)
    captured, resume = asyncio.Event(), asyncio.Event()

    @asynccontextmanager
    async def paused_database():
        captured.set()
        await resume.wait()
        async with sessions(readers.connection)() as session:
            yield session

    run = asyncio.create_task(readers.flush(session_factory=paused_database))
    try:
        await asyncio.wait_for(captured.wait(), 5)
        first = await readers.read_at(*reader)
        await readers.read(*reader)
    finally:
        resume.set()
        await run
    second = await readers.read_at(*reader)
    assert await readers.saved() == {reader: first}
    assert await readers.waiting() == {f"{reader[0]}:{reader[1]}"}

    await readers.flush()
    assert await readers.saved() == {reader: second}
    assert await readers.waiting() == set()


async def test_a_failed_database_write_keeps_its_cursors_waiting(readers):
    pairs = await readers.seed(3)

    assert await readers.flush(session_factory=unavailable_database) == 0
    assert await readers.waiting() == {f"{user}:{target}" for user, target in pairs}

    assert await readers.flush() == 3
    assert set(await readers.saved()) == set(pairs)
    assert await readers.waiting() == set()


async def test_a_backlog_drains_over_bounded_runs(readers, monkeypatch):
    monkeypatch.setattr(flush, "FLUSH_BATCH_SIZE", 3)
    monkeypatch.setattr(flush, "FLUSH_MAX_BATCHES", 2)
    pairs = await readers.seed(8)

    assert await readers.flush() == 6
    assert len(await readers.saved()) == 6
    assert len(await readers.waiting()) == 2

    assert await readers.flush() == 2
    assert set(await readers.saved()) == set(pairs)
    assert await readers.waiting() == set()


@pytest.mark.parametrize("command", ["srandmember", "mget", "eval"])
async def test_a_stalled_valkey_call_ends_the_run_and_loses_nothing(readers, command):
    pairs = await readers.seed(2)

    # The guard only stops a hung test: a call without its own deadline never returns.
    async with asyncio.timeout(10):
        await readers.flush(client=StalledClient(readers.client, command))
    assert await readers.waiting() == {f"{user}:{target}" for user, target in pairs}

    await readers.flush()
    assert set(await readers.saved()) == set(pairs)
    assert await readers.waiting() == set()


async def test_an_unreadable_cursor_does_not_hold_back_the_others(readers):
    broken, *rest = await readers.seed(3)
    await readers.client.set(readers.cache_key(*broken), "not a cursor")

    assert await readers.flush() == 2
    assert set(await readers.saved()) == set(rest)
    assert await readers.waiting() == {f"{broken[0]}:{broken[1]}"}


async def test_a_waiting_thread_cursor_does_not_rewind_a_newer_saved_position(cursor_db):
    user, thread = generate_id(), generate_id()
    await live(cursor_db, users=[user], threads=[thread])
    newer = AT + timedelta(minutes=5)
    async with AsyncSession(bind=cursor_db) as session:
        await ChatReadStateOperations(session)._upsert_thread_cursor_pg(user, thread, newer)
        await session.execute(
            upsert_live_thread_cursors([
                {"root_message_id": thread, "user_id": user, "last_read_at": AT}
            ])
        )
        await session.commit()
        saved = await session.scalar(text("SELECT last_read_at FROM chat_thread_read_cursors"))
    assert saved == newer


async def test_reconciling_many_cursors_takes_one_round_trip(cursor_db, cursor_cache, monkeypatch):
    client, dirty, key = cursor_cache
    user, message = generate_id(), generate_id()
    saved = {generate_id(): ChannelCursor(generate_id(), message, AT) for _ in range(3)}
    keys = {channel: key(user, channel) for channel in saved}
    async with AsyncSession(bind=cursor_db) as session:
        rows = [cursor.row(user, channel) for channel, cursor in saved.items()]
        await session.execute(upsert_cursors([{**row, "needs_cache_refresh": True} for row in rows]))
        await session.commit()
    commands = AsyncMock(wraps=client.execute_command)
    monkeypatch.setattr(client, "execute_command", commands)

    assert await flush.reconcile_channel_cursors(client, sessions(cursor_db)) == 3
    assert commands.await_count == 1
    for channel, cursor in saved.items():
        assert ChannelCursor.decode(await client.get(keys[channel])) == cursor
    assert set(await client.smembers(dirty)) == {f"{user}:{channel}" for channel in saved}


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
        await flush._flush_channel_cursors(client, sessions(cursor_db))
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


async def test_flush_skips_cursors_of_deleted_parents_and_persists_the_rest(cursor_db, cursor_cache):
    client, dirty, key = cursor_cache
    user, gone_user, channel, gone_channel, message = [generate_id() for _ in range(5)]
    await live(cursor_db, users=[user], channels=[channel])
    await enforce_parent_keys(cursor_db)
    for member, room in ((user, channel), (user, gone_channel), (gone_user, channel)):
        key(member, room)
        await cache_cursor(client, member, room, ChannelCursor(generate_id(), message, AT))

    await flush._flush_channel_cursors(client, sessions(cursor_db))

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

    async with AsyncSession(bind=cursor_db) as session:
        ops = ChatReadStateOperations(session)
        monkeypatch.setattr(ops, "_preceding_message", AsyncMock(return_value=None))
        await ops.mark_channel_unread(user, channel, message)
        assert await ops.get_channel_read_cursor(user, channel) == (None, EPOCH)
    assert ChannelCursor.decode(await client.get(cache_key)) == earlier
    latest = ChannelCursor(generate_id(), message, AT)
    if later_write:
        await cache_cursor(client, user, channel, latest)
    assert await flush.reconcile_channel_cursors(client, sessions(cursor_db)) == 1
    async with AsyncSession(bind=cursor_db) as session:
        assert await ChatReadStateOperations(session).get_channel_read_cursor(user, channel) == (
            (message, AT) if later_write else (None, EPOCH)
        )
        assert not (
            await session.execute(text("SELECT needs_cache_refresh FROM chat_read_cursors"))
        ).scalar_one()
    await flush._flush_channel_cursors(client, sessions(cursor_db))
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
    monkeypatch.setattr(flush, "cache_cursors", AsyncMock(side_effect=TimeoutError))

    assert await flush.reconcile_channel_cursors(client, sessions(cursor_db)) == 0
    async with AsyncSession(bind=cursor_db) as session:
        assert (
            await session.execute(text("SELECT needs_cache_refresh FROM chat_read_cursors"))
        ).scalar_one()
