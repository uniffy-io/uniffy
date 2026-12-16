"""Pool liveness replaces a connection the server closed and keeps a healthy idle one."""

import asyncio
from types import SimpleNamespace

import asyncpg
import pytest
from sqlalchemy import text
from sqlalchemy.util import greenlet_spawn

from uniffy.infrastructure.database import open_driver_connection, open_session
from uniffy.infrastructure.database import session as database_session
from uniffy.infrastructure.database.session import PoolLiveness

pytestmark = pytest.mark.asyncio(loop_scope="session")


async def test_a_connection_terminated_by_the_server_never_reaches_a_caller(database):
    assert database_session._engine is not None
    pool = database_session._engine.sync_engine.pool
    assert not pool._pre_ping, "the default pool must not ping on every checkout"

    async with open_driver_connection() as victim:
        victim_pid = await victim.fetchval("SELECT pg_backend_pid()")

    admin = await asyncpg.connect(dsn=database_session.get_database_url().replace("+asyncpg", ""))
    try:
        assert await admin.fetchval("SELECT pg_terminate_backend($1)", victim_pid)
    finally:
        await admin.close()
    for _ in range(100):
        if victim.is_closed():
            break
        await asyncio.sleep(0.02)
    assert victim.is_closed()

    seen = set()
    for attempt in range(pool.checkedin() + 2):
        if attempt % 2:
            async with open_driver_connection() as connection:
                seen.add(await connection.fetchval("SELECT pg_backend_pid()"))
        else:
            async with open_session() as session:
                seen.add((await session.execute(text("SELECT pg_backend_pid()"))).scalar_one())
    assert victim_pid not in seen


async def test_a_healthy_connection_idle_past_the_threshold_passes_its_ping(database):
    clock = SimpleNamespace(now=100.0)
    liveness = PoolLiveness(30, lambda: clock.now)
    async with open_driver_connection() as connection:
        pooled, record = SimpleNamespace(driver_connection=connection), SimpleNamespace(info={})
        liveness.on_checkin(pooled, record)
        clock.now += 31
        await greenlet_spawn(liveness.on_checkout, pooled, record, None)
        assert not connection.is_closed()
