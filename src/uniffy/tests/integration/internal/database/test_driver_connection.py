"""Pooled driver connections return to the pool in a reusable state or not at all."""

import asyncio

import asyncpg
import pytest

from uniffy.infrastructure.database import open_driver_connection
from uniffy.infrastructure.database import session as database_session

pytestmark = pytest.mark.asyncio(loop_scope="session")


def _checked_out() -> int:
    assert database_session._engine is not None
    return database_session._engine.sync_engine.pool.checkedout()


async def test_a_read_returns_an_open_connection_outside_a_transaction(database):
    before = _checked_out()
    async with open_driver_connection() as connection:
        assert await connection.fetchval("SELECT 1") == 1
    assert _checked_out() == before
    assert not connection.is_closed()
    assert not connection.is_in_transaction()


async def test_a_statement_error_keeps_the_connection(database):
    before = _checked_out()
    with pytest.raises(asyncpg.DivisionByZeroError):
        async with open_driver_connection() as connection:
            await connection.fetchval("SELECT 1 / 0")
    assert _checked_out() == before
    assert not connection.is_closed()


async def test_cancellation_mid_statement_discards_the_connection(database):
    before = _checked_out()
    started = asyncio.Event()
    lent: list[asyncpg.Connection] = []

    async def slow_read() -> None:
        async with open_driver_connection() as connection:
            lent.append(connection)
            started.set()
            await connection.fetchval("SELECT pg_sleep(5)")

    task = asyncio.create_task(slow_read())
    await started.wait()
    await asyncio.sleep(0.05)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert _checked_out() == before
    assert lent[0].is_closed()

    async with open_driver_connection() as connection:
        assert await connection.fetchval("SELECT 1") == 1


async def test_a_connection_left_inside_a_transaction_is_discarded(database):
    before = _checked_out()
    async with open_driver_connection() as connection:
        await connection.execute("BEGIN")
    assert _checked_out() == before
    assert connection.is_closed()
