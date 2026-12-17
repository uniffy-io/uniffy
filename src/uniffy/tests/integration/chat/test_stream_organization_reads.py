"""One event in a busy channel costs the database one read, however many streams are open."""

import asyncio

import pytest
from sqlalchemy import event

from uniffy.core.types import generate_id
from uniffy.domains.chat.streaming.scope import ChannelOrganizationFilter
from uniffy.infrastructure.database import session as database_session

pytestmark = pytest.mark.asyncio(loop_scope="session")

# Ten times the test pool (10 plus 20 overflow): one checkout per stream would queue for it.
OPEN_STREAMS = 300
CHANNEL_READ = "FROM chat_channels"


async def test_open_streams_place_a_channel_with_one_database_read(threads) -> None:
    engine = database_session._engine  # noqa: SLF001 - count what the real pool executes
    assert engine is not None
    reads: list[str] = []

    def count(conn: object, cursor: object, statement: str, *_: object) -> None:
        if CHANNEL_READ in statement:
            reads.append(statement)

    event.listen(engine.sync_engine, "before_cursor_execute", count)
    try:
        own = [ChannelOrganizationFilter(threads.org_id) for _ in range(OPEN_STREAMS)]
        foreign = [ChannelOrganizationFilter(generate_id()) for _ in range(OPEN_STREAMS)]
        payload = {"channel_id": str(threads.channel_id)}

        admitted = await asyncio.gather(*(scope.admits(payload) for scope in own + foreign))
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", count)

    assert admitted == [True] * OPEN_STREAMS + [False] * OPEN_STREAMS
    assert len(reads) == 1
