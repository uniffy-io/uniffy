"""Streams, pools and loops that end leave nothing behind on the server."""

import asyncio
import gc
import weakref
from contextlib import aclosing

import pytest

from uniffy.infrastructure.valkey import pubsub, subscribers
from uniffy.tests.integration.internal.valkey.conftest import (
    HANG_SECONDS,
    READY,
    Lab,
    becomes,
    client_ids,
    next_event,
)


@pytest.fixture
def process(lab: Lab, monkeypatch: pytest.MonkeyPatch) -> Lab:
    """The process wide pub/sub state as it is before startup."""
    monkeypatch.setattr(subscribers, "_loop_pool", None)
    monkeypatch.setattr(pubsub, "_shutdown_event", None)
    monkeypatch.setattr(pubsub, "_pubsub_client", None)
    return lab


async def test_a_stream_cancelled_before_its_subscribe_is_confirmed_leaves_nothing(
    lab: Lab,
) -> None:
    pool = lab.pool()

    async def listen(name: str) -> None:
        with lab.join(pool, name) as stream:
            await next_event(stream)
            await asyncio.Event().wait()

    with lab.join(pool, "held") as holder:
        assert await next_event(holder) is READY
        for turns in range(12):
            listening = asyncio.create_task(listen(f"cancelled {turns}"))
            for _ in range(turns):
                await asyncio.sleep(0)
            listening.cancel()
            await asyncio.wait([listening])
        # Commands run in order, so a READY for this one means the ones above were handled.
        with lab.join(pool, "after") as after:
            assert await next_event(after) is READY
            assert await lab.channels() == {"held", "after"}


async def test_a_pool_without_streams_holds_no_connection_and_no_task(lab: Lab) -> None:
    before = asyncio.all_tasks()
    pool = lab.pool(limit=2)
    assert asyncio.all_tasks() == before
    with lab.join(pool, "one") as one, lab.join(pool, "two") as two:
        for stream in (one, two):
            assert await next_event(stream) is READY
        used = set(client_ids(pool))
        assert len(used) == 2
        assert await lab.connected(used) == used

    async def new_tasks() -> set[asyncio.Task]:
        return asyncio.all_tasks() - before

    await becomes(set(), new_tasks)
    await becomes(set(), lambda: lab.connected(used))


async def test_generators_stop_once_shutdown_is_signalled(process: Lab) -> None:
    channel = process.name("served")
    ready = asyncio.Event()

    async def listen() -> str:
        async for payload in pubsub.subscribe_channels(channel, notify_subscriptions=True):
            if payload == {"_subscription_ready": True}:
                ready.set()
        return "stopped"

    await pubsub.init_pubsub()
    listening = [asyncio.create_task(listen()) for _ in range(3)]
    try:
        async with asyncio.timeout(HANG_SECONDS):
            await ready.wait()
            pubsub.signal_pubsub_shutdown()
            assert await asyncio.gather(*listening) == ["stopped"] * 3
        assert [payload async for payload in pubsub.subscribe_channels(channel)] == []
    finally:
        await pubsub.close_pubsub()


async def test_closing_pubsub_ends_a_connection_whose_consumer_does_not_read(process: Lab) -> None:
    await pubsub.init_pubsub()
    async with aclosing(
        pubsub.subscribe_channels(process.name("stuck"), notify_subscriptions=True)
    ) as events:
        assert await anext(events) == {"_subscription_ready": True}
        used = set(client_ids(subscribers.subscriber_pool()))
        assert len(used) == 1

        await pubsub.close_pubsub()

        await becomes(set(), lambda: process.connected(used))
        assert [payload async for payload in events] == []


async def test_a_consumer_that_closes_its_generator_early_unsubscribes(process: Lab) -> None:
    names = [process.name("a"), process.name("b")]
    try:
        await pubsub.subscribe_channels(*names).aclose()
        assert subscribers._loop_pool is None

        async with aclosing(pubsub.subscribe_channels(*names, notify_subscriptions=True)) as events:
            async for payload in events:
                if payload is not None:
                    break
            assert await process.channels() == {"a", "b"}
        await becomes(set(), process.channels)
    finally:
        await subscribers.close_subscriber_pool()


def test_a_loop_that_closes_under_its_streams_does_not_break_the_next_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(subscribers, "_loop_pool", None)
    monkeypatch.setattr(pubsub, "_shutdown_event", None)
    monkeypatch.setattr(pubsub, "_pubsub_client", None)
    loops: list[weakref.ref[asyncio.AbstractEventLoop]] = []

    async def serve(channel: str) -> None:
        loops.append(weakref.ref(asyncio.get_running_loop()))
        ready = asyncio.Event()

        async def listen() -> None:
            async for payload in pubsub.subscribe_channels(channel, notify_subscriptions=True):
                if payload == {"_subscription_ready": True}:
                    ready.set()

        listening = asyncio.create_task(listen())
        async with asyncio.timeout(HANG_SECONDS):
            await ready.wait()
        assert not listening.done()

    for run in range(3):
        with asyncio.Runner() as restart:
            restart.run(serve(f"test:{id(loops)}:{run}"))

    gc.collect()
    assert [loop() is None for loop in loops[:-1]] == [True, True]
