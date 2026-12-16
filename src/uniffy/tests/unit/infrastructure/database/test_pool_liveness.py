from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from sqlalchemy import exc as sa_exc
from sqlalchemy.util import greenlet_spawn

from uniffy.infrastructure.database.session import PoolLiveness


class Clock:
    def __init__(self) -> None:
        self.now = 100.0

    def __call__(self) -> float:
        return self.now


def pooled(*, closed: bool = False, ping: AsyncMock | None = None):
    driver = SimpleNamespace(
        is_closed=lambda: closed, execute=ping or AsyncMock(return_value="SELECT")
    )
    return SimpleNamespace(driver_connection=driver), SimpleNamespace(info={})


async def checkout(liveness: PoolLiveness, dbapi_connection, record) -> None:
    await greenlet_spawn(liveness.on_checkout, dbapi_connection, record, None)


async def test_a_closed_connection_is_replaced_without_a_round_trip():
    connection, record = pooled(closed=True)
    with pytest.raises(sa_exc.InvalidatePoolError):
        await checkout(PoolLiveness(30), connection, record)
    connection.driver_connection.execute.assert_not_awaited()


async def test_a_recently_used_connection_is_lent_without_a_round_trip():
    clock = Clock()
    liveness = PoolLiveness(30, clock)
    connection, record = pooled()
    liveness.on_checkin(connection, record)
    clock.now += 30
    await checkout(liveness, connection, record)
    connection.driver_connection.execute.assert_not_awaited()


async def test_a_connection_idle_past_the_threshold_is_pinged_once():
    clock = Clock()
    liveness = PoolLiveness(30, clock)
    connection, record = pooled()
    liveness.on_checkin(connection, record)
    clock.now += 31
    await checkout(liveness, connection, record)
    connection.driver_connection.execute.assert_awaited_once()
    assert connection.driver_connection.execute.await_args.args == ("SELECT 1",)


@pytest.mark.parametrize("failure", [TimeoutError(), ConnectionResetError(), OSError()])
async def test_a_failed_idle_ping_replaces_the_connection(failure):
    clock = Clock()
    liveness = PoolLiveness(30, clock)
    connection, record = pooled(ping=AsyncMock(side_effect=failure))
    liveness.on_checkin(connection, record)
    clock.now += 31
    with pytest.raises(sa_exc.InvalidatePoolError):
        await checkout(liveness, connection, record)


async def test_a_fresh_connection_and_a_zero_threshold_never_ping():
    clock = Clock()
    fresh, fresh_record = pooled()
    await checkout(PoolLiveness(30, clock), fresh, fresh_record)
    fresh.driver_connection.execute.assert_not_awaited()

    never = PoolLiveness(0, clock)
    connection, record = pooled()
    never.on_checkin(connection, record)
    clock.now += 3600
    await checkout(never, connection, record)
    connection.driver_connection.execute.assert_not_awaited()


def test_a_checkin_without_a_connection_leaves_no_idle_stamp():
    _, record = pooled()
    PoolLiveness(30).on_checkin(None, record)
    assert record.info == {}
