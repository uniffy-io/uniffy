"""When a process stops, its streams end in turns and none outlives the wait."""

import asyncio
import signal
from collections.abc import AsyncIterator
from contextlib import AsyncExitStack

import pytest

from uniffy.core.streaming import drain as drain_module
from uniffy.core.streaming.drain import StreamDrain

# Long enough that no later turn comes up during a test.
_AN_HOUR = 3600.0
# Only stops a hung test.
HANG_SECONDS = 10


@pytest.fixture
def drain() -> StreamDrain:
    return StreamDrain()


@pytest.fixture
async def streams(drain: StreamDrain) -> AsyncIterator[list[asyncio.Event]]:
    """Four open streams, as the events their handlers watch."""
    events = [asyncio.Event() for _ in range(4)]
    async with AsyncExitStack() as held:
        for event in events:
            await held.enter_async_context(drain.following(event))
        yield events


async def _told(events: list[asyncio.Event]) -> int:
    await asyncio.sleep(0.05)
    return sum(event.is_set() for event in events)


async def _stays_open(drain: StreamDrain, event: asyncio.Event) -> None:
    async with drain.following(event):
        await asyncio.Event().wait()


async def test_streams_stay_open_while_the_process_runs(streams: list[asyncio.Event]) -> None:
    assert await _told(streams) == 0


async def test_streams_end_in_turns(drain: StreamDrain, streams: list[asyncio.Event]) -> None:
    drain.begin(_AN_HOUR)

    assert await _told(streams) == 1


async def test_a_second_stop_can_only_shorten_the_wait(
    drain: StreamDrain, streams: list[asyncio.Event]
) -> None:
    drain.begin(_AN_HOUR)
    drain.begin(0)
    assert await _told(streams) == len(streams)

    drain.begin(_AN_HOUR)
    late = asyncio.Event()
    async with drain.following(late):
        assert await _told([late]) == 1


async def test_a_stream_that_has_ended_is_left_alone(drain: StreamDrain) -> None:
    ended = asyncio.Event()
    async with drain.following(ended):
        pass

    drain.begin(0)

    assert await _told([ended]) == 0


async def test_a_stream_that_stays_is_cancelled(
    drain: StreamDrain, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(drain_module, "_LAST_LOOK_SECONDS", 0.0)
    event = asyncio.Event()
    stream = asyncio.create_task(_stays_open(drain, event))
    await asyncio.sleep(0)

    drain.begin(0)

    async with asyncio.timeout(HANG_SECONDS):
        await stream
    assert event.is_set()


async def test_a_timeout_of_the_handler_itself_is_not_hidden(drain: StreamDrain) -> None:
    with pytest.raises(TimeoutError):
        async with drain.following(asyncio.Event()):
            raise TimeoutError


async def test_a_stop_signal_reaches_the_server_and_the_streams(
    drain: StreamDrain, streams: list[asyncio.Event]
) -> None:
    server_heard = asyncio.Event()
    loop = asyncio.get_running_loop()
    loop.add_signal_handler(signal.SIGTERM, server_heard.set)
    try:
        with drain.on_stop_signals():
            signal.raise_signal(signal.SIGTERM)
            async with asyncio.timeout(HANG_SECONDS):
                await server_heard.wait()
            assert await _told(streams) >= 1
    finally:
        loop.remove_signal_handler(signal.SIGTERM)


async def test_handlers_are_put_back_and_a_deadly_signal_stays_deadly(drain: StreamDrain) -> None:
    before = {number: signal.getsignal(number) for number in (signal.SIGTERM, signal.SIGINT)}
    assert before[signal.SIGTERM] is signal.SIG_DFL

    with drain.on_stop_signals():
        assert signal.getsignal(signal.SIGTERM) is signal.SIG_DFL
        assert signal.getsignal(signal.SIGINT) is not before[signal.SIGINT]

    assert {number: signal.getsignal(number) for number in before} == before
