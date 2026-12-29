"""Pools of the test's own on the live server, watched through a second connection."""

import asyncio
import os
from collections.abc import AsyncIterator, Awaitable, Callable, Generator
from contextlib import AbstractContextManager, ExitStack, contextmanager

import pytest
import valkey.asyncio as aioredis
from valkey.asyncio.connection import AbstractConnection
from valkey.exceptions import ValkeyError

from uniffy.core.json_codec import dumps_bytes
from uniffy.core.types import generate_id
from uniffy.infrastructure.valkey import pubsub, subscribers
from uniffy.infrastructure.valkey.config import ValkeyConfig
from uniffy.infrastructure.valkey.subscribers import SubscriberPool, new_subscriber_connection
from uniffy.infrastructure.valkey.subscription import Subscription, SubscriptionSignal

READY = SubscriptionSignal.READY
# Only stops a hung test.
HANG_SECONDS = 20.0


async def becomes[T](expected: T, read: Callable[[], Awaitable[T]]) -> None:
    async with asyncio.timeout(HANG_SECONDS):
        while await read() != expected:
            await asyncio.sleep(0.01)


async def next_event(stream: Subscription) -> dict | SubscriptionSignal:
    """The next message or signal, past the idle ticks."""
    async with asyncio.timeout(HANG_SECONDS):
        while (event := await stream.receive(1.0)) is None:
            pass
        return event


def client_ids(pool: SubscriberPool) -> list[int]:
    """The server's ids of the connections that currently serve ``pool``."""
    links = [connection._link for connection in pool._connections if not connection.down]
    return [link.client_id for link in links if link is not None and link.restored.is_set()]


class Lab:
    """Pools and channel names only this test uses, and the server's own view of them."""

    def __init__(self, observer: aioredis.Redis) -> None:
        self.observer = observer
        self.prefix = f"test:{generate_id().hex}"
        self.reachable = True
        self.pools: list[SubscriberPool] = []

    def pool(self, limit: int = 1) -> SubscriberPool:
        pool = SubscriberPool(limit, self._connection)
        self.pools.append(pool)
        return pool

    def _connection(self) -> AbstractConnection:
        connection = new_subscriber_connection()
        if not self.reachable:
            connection.port = 1
        return connection

    def name(self, name: str) -> str:
        return f"{self.prefix}:{name}"

    def join(
        self, pool: SubscriberPool, *names: str, takes_ready: bool = True
    ) -> AbstractContextManager[Subscription]:
        return pool.subscription([self.name(name) for name in names], takes_ready=takes_ready)

    @contextmanager
    def joined(
        self, pool: SubscriberPool, streams: dict[str, tuple[str, ...]]
    ) -> Generator[dict[str, Subscription]]:
        with ExitStack() as held:
            yield {
                key: held.enter_context(self.join(pool, *names)) for key, names in streams.items()
            }

    async def publish(self, name: str, **payload: object) -> None:
        await self.observer.publish(self.name(name), dumps_bytes(payload))

    async def channels(self) -> set[str]:
        """The channels of this test that have a subscriber on the server."""
        found = await self.observer.pubsub_channels(f"{self.prefix}:*")
        return {channel.decode().removeprefix(f"{self.prefix}:") for channel in found}

    async def connected(self, ids: set[int]) -> set[int]:
        return ids & {int(client["id"]) for client in await self.observer.client_list()}

    async def drop(self, pool: SubscriberPool) -> None:
        """Kill the one connection of ``pool``."""
        [client_id] = client_ids(pool)
        await self.observer.client_kill_filter(_id=str(client_id))

    async def reconnected(self, pool: SubscriberPool, killed: list[int]) -> None:
        async def replaced() -> bool:
            return bool(client_ids(pool)) and not set(killed) & set(client_ids(pool))

        await becomes(True, replaced)


@pytest.fixture
async def lab() -> AsyncIterator[Lab]:
    observer = aioredis.from_url(ValkeyConfig.from_env().to_url())
    lab = Lab(observer)
    try:
        try:
            await observer.ping()
        except (ValkeyError, OSError) as error:
            if os.getenv("CI"):
                raise
            pytest.skip(f"no Valkey: {error}")
        yield lab
    finally:
        for pool in lab.pools:
            await pool.close()
        await observer.aclose()


@pytest.fixture
def ready_at_once(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(subscribers, "READY_SPREAD_SECONDS", 0.0)


@pytest.fixture
async def process_pool(
    lab: Lab, monkeypatch: pytest.MonkeyPatch, ready_at_once: None
) -> AsyncIterator[SubscriberPool]:
    """The pool behind ``subscribe_channels``, with one connection."""
    monkeypatch.setattr(pubsub, "_pubsub_client", None)
    monkeypatch.setattr(pubsub, "_shutdown_event", None)
    monkeypatch.setattr(subscribers, "_loop_pool", None)
    monkeypatch.setattr(subscribers, "PUBSUB_CONNECTIONS", 1)
    await pubsub.init_pubsub()
    yield subscribers.subscriber_pool()
    await pubsub.close_pubsub()
