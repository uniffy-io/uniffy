"""What callers of ``subscribe_channels`` see."""

from collections.abc import AsyncIterator
from contextlib import aclosing

import pytest

from uniffy.infrastructure.valkey import pubsub, subscribers
from uniffy.infrastructure.valkey.subscribers import SubscriberPool
from uniffy.infrastructure.valkey.subscription import SubscriptionLostError
from uniffy.tests.unit.infrastructure.valkey.scripted_server import Server


@pytest.fixture
async def server(monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[Server]:
    server = Server()
    pool = SubscriberPool(1, server.connection)
    monkeypatch.setattr(pubsub, "subscriber_pool", lambda: pool)
    monkeypatch.setattr(pubsub, "_shutdown_event", None)
    monkeypatch.setattr(subscribers, "READY_SPREAD_SECONDS", 0.0)
    yield server
    await pool.close()


async def test_a_caller_that_asks_for_ready_gets_it_first_and_after_a_drop(server: Server) -> None:
    async with aclosing(pubsub.subscribe_channels("a", "b", notify_subscriptions=True)) as events:
        assert await anext(events) == {"_subscription_ready": True}
        server.sockets[-1].publish(b"a", b'{"number":1}')
        assert await anext(events) == {"number": 1}
        server.sockets[-1].drop()
        assert await anext(events) == {"_subscription_ready": True}
        server.sockets[-1].publish(b"b", b'{"number":2}')
        assert await anext(events) == {"number": 2}


async def test_other_callers_see_only_payloads_and_an_error_after_a_drop(server: Server) -> None:
    async with aclosing(pubsub.subscribe_channels("a")) as events:
        assert await anext(events) is None
        server.sockets[-1].publish(b"a", b'{"number":1}')
        assert await anext(events) == {"number": 1}
        server.sockets[-1].drop()
        with pytest.raises(SubscriptionLostError):
            await anext(events)


async def test_a_subscription_names_at_least_one_channel() -> None:
    with pytest.raises(ValueError, match="at least one channel"):
        await anext(pubsub.subscribe_channels())
