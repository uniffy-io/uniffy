"""A stream hears about every gap: dropped connections, dead connections, full queues."""

import asyncio
import random
from contextlib import ExitStack

import pytest

from uniffy.infrastructure.valkey import subscribers, subscription
from uniffy.infrastructure.valkey.subscription import Subscription, SubscriptionLostError
from uniffy.tests.integration.internal.valkey.conftest import (
    READY,
    Lab,
    becomes,
    client_ids,
    next_event,
)


@pytest.mark.usefixtures("ready_at_once")
async def test_a_killed_connection_reports_ready_and_delivers_again(lab: Lab) -> None:
    pool = lab.pool()
    with lab.join(pool, "one", "both") as first, lab.join(pool, "two", "both") as second:
        for stream in (first, second):
            assert await next_event(stream) is READY

        await lab.drop(pool)

        for stream in (first, second):
            assert await next_event(stream) is READY
        await lab.publish("one", number=1)
        await lab.publish("both", number=2)
        assert [await next_event(first) for _ in range(2)] == [{"number": 1}, {"number": 2}]
        assert await next_event(second) == {"number": 2}


@pytest.mark.usefixtures("ready_at_once")
async def test_events_that_go_missing_are_followed_by_a_ready(lab: Lab) -> None:
    pool = lab.pool()
    drops = 5
    dropping = True

    async def publish() -> None:
        number = 0
        while dropping:
            number += 1
            await lab.publish("numbered", number=number)
        await lab.publish("numbered", number=number + 1, last=True)

    async def watch(stream: Subscription) -> tuple[int, int]:
        """Follow the numbers; where some are missing, a READY has to come."""
        previous: int | None = None
        unreported = False
        readies = received = 0
        while True:
            event = await next_event(stream)
            if event is READY:
                readies, previous, unreported = readies + 1, None, False
                continue
            number = event["number"]
            if previous is not None and number != previous + 1:
                unreported = True
            received, previous = received + 1, number
            if event.get("last"):
                if unreported:
                    assert await next_event(stream) is READY
                return readies, received

    with lab.join(pool, "numbered") as stream:
        watching = asyncio.create_task(watch(stream))
        await lab.reconnected(pool, [])
        publishing = asyncio.create_task(publish())
        for _ in range(drops):
            killed = client_ids(pool)
            await lab.drop(pool)
            await lab.reconnected(pool, killed)
        dropping = False
        await publishing
        readies, received = await watching
        assert 0 < readies <= drops + 1
        assert received


async def test_streams_take_turns_to_hear_about_a_drop(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(subscribers, "READY_SPREAD_SECONDS", 3600.0)
    pool = lab.pool()
    with lab.joined(pool, {str(number): ("all",) for number in range(4)}) as streams:
        for stream in streams.values():
            assert await next_event(stream) is READY
        killed = client_ids(pool)
        await lab.drop(pool)
        await lab.reconnected(pool, killed)
        await lab.publish("all", number=1)
        # One turn is now. The others are far away and do not hold messages back.
        events = [[await next_event(stream)] for stream in streams.values()]
        await lab.publish("all", number=2)
        for stream, received in zip(streams.values(), events, strict=True):
            while received[-1] != {"number": 2}:
                received.append(await next_event(stream))
        assert sum(received.count(READY) for received in events) == 1

        with lab.join(pool, "all") as newcomer:
            assert await next_event(newcomer) is READY


async def test_a_reconnect_restores_exactly_the_channels_still_wanted(lab: Lab) -> None:
    pool = lab.pool()
    chosen = random.Random(3)
    held: dict[str, tuple[ExitStack, Subscription]] = {}
    with ExitStack() as cleanup:
        for step in range(300):
            name = f"c{chosen.randrange(40)}"
            if name in held:
                held.pop(name)[0].close()
            else:
                leave = cleanup.enter_context(ExitStack())
                held[name] = (leave, leave.enter_context(lab.join(pool, name, "everyone")))
            if step % 25 == 0 and client_ids(pool):
                await lab.drop(pool)
            await asyncio.sleep(0)

        await becomes({*held, "everyone"}, lab.channels)
        for name in held:
            await lab.publish(name, last=name)
        for name, (_, stream) in held.items():
            while (event := await next_event(stream)) is READY:
                pass
            assert event == {"last": name}


@pytest.mark.usefixtures("ready_at_once")
async def test_a_dead_connection_ends_its_streams_while_the_others_deliver(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    pool = lab.pool(limit=2)
    with lab.join(pool, "healthy") as healthy:
        with lab.join(pool, "doomed") as doomed, lab.join(pool, "healthy") as busier:
            for stream in (healthy, doomed, busier):
                assert await next_event(stream) is READY
            [alive, dead] = pool._connections
            assert alive.load > dead.load
            monkeypatch.setattr(subscribers, "RECOVERY_SECONDS", 0.5)
            lab.reachable = False
            await lab.observer.client_kill_filter(_id=str(dead._link.client_id))

            async def is_down() -> bool:
                return dead.down

            await becomes(True, is_down)
            with lab.join(pool, "newcomer") as newcomer:
                assert await next_event(newcomer) is READY
                assert alive.load == 3
            with pytest.raises(SubscriptionLostError):
                await next_event(doomed)
            await lab.publish("healthy", number=1)
            assert await next_event(healthy) == {"number": 1}

        # Its client comes back to the connection that works, not to another attempt.
        with lab.join(pool, "doomed") as returned:
            assert await next_event(returned) is READY
            assert pool._connections == [alive]


async def test_a_stream_never_gets_ready_from_a_connection_that_cannot_open(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(subscribers, "RECOVERY_SECONDS", 0.5)
    lab.reachable = False
    pool = lab.pool()
    with lab.join(pool, "early") as early, pytest.raises(SubscriptionLostError):
        await next_event(early)
    lab.reachable = True
    with lab.join(pool, "late") as late:
        assert await next_event(late) is READY


@pytest.mark.usefixtures("ready_at_once")
async def test_a_stream_that_cannot_take_ready_gets_an_error_for_a_gap(lab: Lab) -> None:
    pool = lab.pool()
    with (
        lab.join(pool, "both") as takes,
        lab.join(pool, "both", takes_ready=False) as cannot,
    ):
        for stream in (takes, cannot):
            assert await next_event(stream) is READY
        await lab.drop(pool)
        with pytest.raises(SubscriptionLostError):
            await next_event(cannot)
        assert await next_event(takes) is READY


async def test_a_full_queue_is_replaced_by_a_ready(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(subscription, "QUEUE_LIMIT", 10)
    pool = lab.pool()
    with (
        lab.join(pool, "busy") as fast,
        lab.join(pool, "busy") as slow,
        lab.join(pool, "busy", takes_ready=False) as cannot,
    ):
        for stream in (fast, slow, cannot):
            assert await next_event(stream) is READY
        for number in range(25):
            await lab.publish("busy", number=number)
            assert await next_event(fast) == {"number": number}

        assert await next_event(slow) is READY
        first = await next_event(slow)
        assert 0 < first["number"] < 25
        rest = [await next_event(slow) for _ in range(first["number"] + 1, 25)]
        assert rest == [{"number": number} for number in range(first["number"] + 1, 25)]
        with pytest.raises(SubscriptionLostError):
            await next_event(cannot)
