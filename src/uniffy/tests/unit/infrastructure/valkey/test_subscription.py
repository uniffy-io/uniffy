"""What one stream hands to its consumer, and in which order, around gaps."""

import asyncio

import pytest

from uniffy.infrastructure.valkey import subscription
from uniffy.infrastructure.valkey.subscription import (
    Subscription,
    SubscriptionLostError,
    SubscriptionSignal,
)

READY = SubscriptionSignal.READY


def stream(*channels: bytes, takes_ready: bool = True) -> Subscription:
    return Subscription(channels or (b"a",), takes_ready=takes_ready)


async def drain(listening: Subscription) -> list[object]:
    events = []
    while (event := await listening.receive(0)) is not None:
        events.append(event)
    return events


async def test_ready_waits_for_every_channel_and_comes_before_early_messages() -> None:
    listening = stream(b"a", b"b")
    listening.confirm(b"a")
    listening.push({"number": 1})
    assert await drain(listening) == []

    listening.confirm(b"b")

    assert await drain(listening) == [READY, {"number": 1}]


async def test_ready_after_a_drop_comes_behind_everything_that_arrived_before_it() -> None:
    listening = stream()
    listening.confirm(b"a")
    assert await drain(listening) == [READY]
    listening.push({"number": 1})
    listening.interrupt(ready_delay=0)
    listening.confirm(b"a")
    listening.push({"number": 3})

    assert await drain(listening) == [{"number": 1}, {"number": 3}, READY]


async def test_no_gap_hides_behind_the_first_ready() -> None:
    listening = stream()
    listening.confirm(b"a")
    listening.push({"number": 1})
    listening.interrupt(ready_delay=0)
    listening.confirm(b"a")
    listening.push({"number": 3})

    assert await drain(listening) == [READY, {"number": 3}]


async def test_messages_flow_while_a_ready_waits_for_its_turn() -> None:
    listening = stream()
    listening.confirm(b"a")
    assert await drain(listening) == [READY]
    listening.interrupt(ready_delay=3600)
    listening.confirm(b"a")
    listening.push({"number": 1})

    assert await drain(listening) == [{"number": 1}]


async def test_a_connection_that_keeps_dropping_does_not_put_a_ready_off() -> None:
    listening = stream()
    listening.confirm(b"a")
    assert await drain(listening) == [READY]
    listening.interrupt(ready_delay=0.02)
    listening.confirm(b"a")
    listening.interrupt(ready_delay=3600)
    await asyncio.sleep(0.03)
    assert await drain(listening) == []

    listening.confirm(b"a")

    assert await drain(listening) == [READY]


async def test_an_overflow_while_a_ready_is_due_reports_one_ready(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(subscription, "QUEUE_LIMIT", 2)
    listening = stream(b"a", b"b")
    for channel in (b"a", b"b"):
        listening.confirm(channel)
    assert await drain(listening) == [READY]
    listening.interrupt(ready_delay=0)
    listening.confirm(b"a")
    for number in range(3):
        listening.push({"number": number})
    listening.confirm(b"b")

    assert await drain(listening) == [{"number": 2}, READY]


async def test_a_stream_without_ready_fails_on_an_overflow(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(subscription, "QUEUE_LIMIT", 2)
    listening = stream(takes_ready=False)
    listening.confirm(b"a")
    assert await drain(listening) == [READY]
    for number in range(3):
        listening.push({"number": number})

    with pytest.raises(SubscriptionLostError):
        await listening.receive(0)


async def test_a_waiting_consumer_wakes_when_the_connection_is_lost() -> None:
    listening = stream()
    waiting = asyncio.create_task(listening.receive(3600))
    await asyncio.sleep(0)
    listening.fail("gone")

    with pytest.raises(SubscriptionLostError):
        await waiting


async def test_a_quiet_stream_ticks() -> None:
    listening = stream()
    listening.confirm(b"a")
    assert await listening.receive(1) is READY
    assert await listening.receive(0.01) is None
