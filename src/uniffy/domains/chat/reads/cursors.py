"""Order cursor mutations independently of their movable message position."""

from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import ColumnClause, TableValuedAlias, bindparam, column, func, or_, select
from sqlalchemy.dialects.postgresql import Insert, insert
from sqlalchemy.types import ARRAY, DateTime, Uuid
from valkey.asyncio import Redis

from uniffy.core.models.chat.channel import ChatChannel
from uniffy.core.models.chat.read_cursor import ChatReadCursor, ChatThreadReadCursor
from uniffy.core.models.chat.thread import ChatThread
from uniffy.core.models.login.user import User
from uniffy.infrastructure.valkey.ops import ops_call

EPOCH = datetime(1, 1, 1, tzinfo=UTC)
CURSOR_KEY = "chat:channel_cursor:{user_id}:{channel_id}"
DIRTY_CURSORS = "chat:dirty_channel_cursors"
THREAD_CURSOR_KEY = "chat:thread_read:{user_id}:{root_message_id}"
DIRTY_THREAD_CURSORS = "chat:dirty_thread_cursors"
CURSOR_TTL = 7 * 24 * 3600

_WRITE_CURSORS = """
for i = 2, #KEYS do
    local arg = (i - 2) * 3 + 2
    local current = redis.call('GET', KEYS[i])
    if not current or string.sub(current, 1, 36) < ARGV[arg] then
        redis.call('SET', KEYS[i], ARGV[arg + 1], 'EX', ARGV[1])
        redis.call('SADD', KEYS[1], ARGV[arg + 2])
    end
end
return 1
"""

_CLEAN_CURSORS = """
for i = 2, #KEYS do
    local current = redis.call('GET', KEYS[i])
    if (current or '') == ARGV[(i - 2) * 2 + 1] then
        redis.call('SREM', KEYS[1], ARGV[(i - 2) * 2 + 2])
    end
end
return 1
"""


@dataclass(frozen=True)
class ChannelCursor:
    revision: UUID
    message_id: UUID | None
    read_at: datetime

    def encode(self) -> str:
        return f"{self.revision}:{self.message_id or ''}:{self.read_at.isoformat()}"

    @classmethod
    def decode(cls, raw: str) -> ChannelCursor:
        revision, message_id, read_at = raw.split(":", 2)
        return cls(
            UUID(revision), UUID(message_id) if message_id else None, datetime.fromisoformat(read_at)
        )

    def row(self, user_id: UUID, channel_id: UUID) -> dict[str, UUID | datetime | bool | None]:
        return {
            "channel_id": channel_id,
            "user_id": user_id,
            "revision": self.revision,
            "last_read_message_id": self.message_id,
            "last_read_at": self.read_at,
        }


async def cache_cursor(
    client: Redis, user_id: UUID, channel_id: UUID, cursor: ChannelCursor
) -> None:
    await cache_cursors(client, [(user_id, channel_id, cursor)])


async def cache_cursors(client: Redis, cursors: list[tuple[UUID, UUID, ChannelCursor]]) -> None:
    """Cache and mark dirty in one round trip; a cursor the cache holds newer stays as it is."""
    if not cursors:
        return
    keys = [CURSOR_KEY.format(user_id=user, channel_id=channel) for user, channel, _ in cursors]
    values = [
        value
        for user, channel, cursor in cursors
        for value in (str(cursor.revision), cursor.encode(), f"{user}:{channel}")
    ]
    async with ops_call("chat", "cursor_write"):
        await client.eval(_WRITE_CURSORS, len(keys) + 1, DIRTY_CURSORS, *keys, CURSOR_TTL, *values)


async def warm_cursors(client: Redis, user_id: UUID, cursors: dict[UUID, ChannelCursor]) -> None:
    if not cursors:
        return
    async with ops_call("chat", "cursor_warm"):
        pipe = client.pipeline(transaction=False)
        for channel_id, cursor in cursors.items():
            pipe.set(
                CURSOR_KEY.format(user_id=user_id, channel_id=channel_id),
                cursor.encode(),
                ex=CURSOR_TTL,
                nx=True,
            )
        await pipe.execute()


async def clean_cursors(
    client: Redis, dirty_set: str, snapshots: list[tuple[str, str, str]]
) -> None:
    """Forget the members whose cursor still holds the value the flush read."""
    if not snapshots:
        return
    async with ops_call("chat", "cursor_clean"):
        await client.eval(
            _CLEAN_CURSORS,
            len(snapshots) + 1,
            dirty_set,
            *(key for key, _, _ in snapshots),
            *(value for _, raw, member in snapshots for value in (raw, member)),
        )


def upsert_cursors(rows: list[dict[str, UUID | datetime | bool | None]]) -> Insert:
    stmt = insert(ChatReadCursor).values(rows)
    return stmt.on_conflict_do_update(
        index_elements=["channel_id", "user_id"],
        set_={
            "last_read_message_id": stmt.excluded.last_read_message_id,
            "last_read_at": stmt.excluded.last_read_at,
            "revision": stmt.excluded.revision,
            "needs_cache_refresh": stmt.excluded.needs_cache_refresh,
        },
        where=ChatReadCursor.revision < stmt.excluded.revision,
    )


def _batch(rows: list[dict[str, Any]], columns: list[ColumnClause]) -> TableValuedAlias:
    # One array per column keeps the statement text identical for every batch size.
    arrays = (
        bindparam(f"{col.name}s", [row[col.name] for row in rows], type_=ARRAY(col.type))
        for col in columns
    )
    return func.unnest(*arrays).table_valued(*columns).render_derived(name="batch")


def upsert_live_cursors(rows: list[dict[str, UUID | datetime | bool | None]]) -> Insert:
    """`upsert_cursors` for a flush batch: a cursor whose channel or user was deleted is skipped,
    so it cannot fail its foreign key and take every other cursor in the batch down with it.
    """
    batch = _batch(
        rows,
        [
            column("channel_id", Uuid()),
            column("user_id", Uuid()),
            column("revision", Uuid()),
            column("last_read_message_id", Uuid()),
            column("last_read_at", DateTime(timezone=True)),
        ],
    )
    live = (
        select(*batch.c)
        .join(ChatChannel, ChatChannel.id == batch.c.channel_id)
        .join(User, User.id == batch.c.user_id)
    )
    stmt = insert(ChatReadCursor).from_select(list(batch.c.keys()), live)
    return stmt.on_conflict_do_update(
        index_elements=["channel_id", "user_id"],
        set_={
            "last_read_message_id": stmt.excluded.last_read_message_id,
            "last_read_at": stmt.excluded.last_read_at,
            "revision": stmt.excluded.revision,
            "needs_cache_refresh": stmt.excluded.needs_cache_refresh,
        },
        where=ChatReadCursor.revision < stmt.excluded.revision,
    )


def upsert_live_thread_cursors(rows: list[dict[str, UUID | datetime]]) -> Insert:
    """Thread cursor flush batch upsert that skips cursors whose thread or user was deleted."""
    batch = _batch(
        rows,
        [
            column("root_message_id", Uuid()),
            column("user_id", Uuid()),
            column("last_read_at", DateTime(timezone=True)),
        ],
    )
    live = (
        select(*batch.c)
        .join(ChatThread, ChatThread.root_message_id == batch.c.root_message_id)
        .join(User, User.id == batch.c.user_id)
    )
    stmt = insert(ChatThreadReadCursor).from_select(list(batch.c.keys()), live)
    return stmt.on_conflict_do_update(
        index_elements=["root_message_id", "user_id"],
        set_={"last_read_at": stmt.excluded.last_read_at},
        # A thread is only ever read further. A cursor that waited here through a Valkey outage
        # must not rewind the newer position written to PostgreSQL directly in the meantime.
        where=or_(
            ChatThreadReadCursor.last_read_at.is_(None),
            ChatThreadReadCursor.last_read_at < stmt.excluded.last_read_at,
        ),
    )
