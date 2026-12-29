"""ARQ cron: flush dirty Valkey read cursors to PostgreSQL every 30s."""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, cast
from uuid import UUID

from loguru import logger
from sqlalchemy import Select, select, tuple_, update
from sqlalchemy.dialects.postgresql import Insert
from valkey.asyncio import Redis

from uniffy.core.database import SESSION_FACTORY_CTX_KEY, SessionFactory
from uniffy.core.models.chat.read_cursor import ChatReadCursor
from uniffy.domains.chat.reads.cursors import (
    CURSOR_KEY,
    DIRTY_CURSORS,
    DIRTY_THREAD_CURSORS,
    EPOCH,
    THREAD_CURSOR_KEY,
    ChannelCursor,
    cache_cursors,
    clean_cursors,
    upsert_live_cursors,
    upsert_live_thread_cursors,
)
from uniffy.infrastructure.valkey.ops import get_ops_client, ops_call

logger = logger.bind(component="chat.reads.flush")

FLUSH_BATCH_SIZE = 500
# Caps one run at 50,000 cursors of each kind; the next run continues with the rest.
FLUSH_MAX_BATCHES = 100


@dataclass(frozen=True)
class _DirtyCursors:
    """One kind of cursor: where its unsaved members wait and how a cached value becomes a row."""

    kind: str
    dirty_set: str
    cache_key: Callable[[UUID, UUID], str]
    row: Callable[[UUID, UUID, str], dict[str, Any]]
    upsert: Callable[[list[dict[str, Any]]], Insert]


def pending_cache_refresh() -> Select:
    # Written as the bare column: the partial index predicate is the bare
    # boolean, and PostgreSQL does not match it against `IS true`.
    return (
        select(ChatReadCursor)
        .where(ChatReadCursor.needs_cache_refresh)
        .order_by(ChatReadCursor.revision)
        .limit(FLUSH_BATCH_SIZE)
    )


async def reconcile_channel_cursors(client: Redis, session_factory: SessionFactory) -> int:
    async with session_factory() as session:
        rows = (await session.execute(pending_cache_refresh())).scalars().all()
        pending = [
            (
                row.user_id,
                row.channel_id,
                ChannelCursor(
                    row.revision,
                    row.last_read_message_id,
                    row.last_read_at.replace(tzinfo=UTC) if row.last_read_at else EPOCH,
                ),
            )
            for row in rows
        ]
        if not pending:
            return 0
        try:
            await cache_cursors(client, pending)
        except Exception:
            logger.opt(exception=True).warning("Cursor cache reconciliation remains pending")
            return 0
        await session.execute(
            update(ChatReadCursor)
            .where(
                tuple_(
                    ChatReadCursor.user_id, ChatReadCursor.channel_id, ChatReadCursor.revision
                ).in_([
                    (user_id, channel_id, cursor.revision) for user_id, channel_id, cursor in pending
                ]),
            )
            .values(needs_cache_refresh=False)
        )
        await session.commit()
    return len(pending)


async def flush_chat_read_cursors(ctx: dict[str, Any]) -> dict[str, Any]:
    client = get_ops_client()
    if client is None:
        return {"status": "skipped", "reason": "valkey not available"}

    session_factory = cast(SessionFactory, ctx[SESSION_FACTORY_CTX_KEY])
    try:
        await reconcile_channel_cursors(client, session_factory)
    except Exception:
        logger.opt(exception=True).warning("Failed to reconcile persisted channel cursors")
    channel_count = await _flush_channel_cursors(client, session_factory)
    thread_count = await _flush_thread_cursors(client, session_factory)

    if channel_count > 0 or thread_count > 0:
        logger.info(
            f"Flushed {channel_count} channel + {thread_count} thread read cursors",
        )

    return {
        "status": "ok",
        "channel_cursors": channel_count,
        "thread_cursors": thread_count,
    }


async def _flush_channel_cursors(client: Redis, session_factory: SessionFactory) -> int:
    channels = _DirtyCursors(
        kind="channel",
        dirty_set=DIRTY_CURSORS,
        cache_key=lambda user, channel: CURSOR_KEY.format(user_id=user, channel_id=channel),
        row=lambda user, channel, raw: ChannelCursor.decode(raw).row(user, channel),
        upsert=upsert_live_cursors,
    )
    return await _flush(client, session_factory, channels)


async def _flush_thread_cursors(client: Redis, session_factory: SessionFactory) -> int:
    threads = _DirtyCursors(
        kind="thread",
        dirty_set=DIRTY_THREAD_CURSORS,
        cache_key=lambda user, root: THREAD_CURSOR_KEY.format(user_id=user, root_message_id=root),
        row=lambda user, root, raw: {
            "root_message_id": root,
            "user_id": user,
            "last_read_at": datetime.fromisoformat(raw),
        },
        upsert=upsert_live_thread_cursors,
    )
    return await _flush(client, session_factory, threads)


async def _flush(client: Redis, session_factory: SessionFactory, dirty: _DirtyCursors) -> int:
    """A failed step ends the run and leaves its members dirty, so the next run retries them."""
    flushed = 0
    for _ in range(FLUSH_MAX_BATCHES):
        try:
            async with ops_call("chat", "cursor_dirty"):
                # A random sample, so members that stay dirty cannot hold back the others.
                members = await client.srandmember(dirty.dirty_set, FLUSH_BATCH_SIZE)
            rows, snapshots = await _snapshot(client, dirty, members)
        except Exception:
            logger.opt(exception=True).warning("Failed to read dirty {} cursors", dirty.kind)
            return flushed

        if rows:
            try:
                async with session_factory() as session:
                    await session.execute(dirty.upsert(rows))
                    await session.commit()
            except Exception:
                logger.opt(exception=True).warning("Failed to persist {} cursors", dirty.kind)
                return flushed
            flushed += len(rows)
        try:
            await clean_cursors(client, dirty.dirty_set, snapshots)
        except Exception:
            logger.opt(exception=True).warning("Failed to clean dirty {} cursors", dirty.kind)
            return flushed
        if len(members) < FLUSH_BATCH_SIZE:
            break
    return flushed


async def _snapshot(
    client: Redis, dirty: _DirtyCursors, members: list[str]
) -> tuple[list[dict[str, Any]], list[tuple[str, str, str]]]:
    """Rows to persist, and the exact value read for each member the flush may forget."""
    parsed: list[tuple[UUID, UUID, str, str]] = []
    for member in members:
        try:
            user, target = (UUID(part) for part in member.split(":", 1))
        except ValueError:
            continue
        parsed.append((user, target, dirty.cache_key(user, target), member))
    if not parsed:
        return [], []

    async with ops_call("chat", "cursor_snapshot"):
        values = await client.mget(*(key for _, _, key, _ in parsed))
    rows = []
    snapshots = []
    for (user, target, key, member), raw in zip(parsed, values, strict=True):
        if raw:
            try:
                rows.append(dirty.row(user, target, raw))
            except ValueError:
                continue
        snapshots.append((key, raw or "", member))
    return rows, snapshots
