"""Ends the open streams of a process that was told to stop, so clients move to another replica."""

import asyncio
import signal
import threading
from collections.abc import AsyncGenerator, Callable, Generator
from contextlib import asynccontextmanager, contextmanager
from dataclasses import dataclass
from functools import partial
from types import FrameType

from loguru import logger

from uniffy.core import env

logger = logger.bind(component="core.streaming.drain")

# Clients load state when they reconnect, so the streams of a stopping process end in turns.
STREAM_DRAIN_SECONDS = max(0.0, env.number("UNIFFY_BACKEND_DRAIN_SECONDS", 10))
# Handlers look at their disconnect event about once a second.
_LAST_LOOK_SECONDS = 2.0


@dataclass(eq=False)
class _OpenStream:
    disconnect: asyncio.Event
    limit: asyncio.Timeout


class StreamDrain:
    """Follows the open streams of this process and ends them once it has to stop.

    The server shuts the app down only after every response has ended. A stream never ends by
    itself, so without this the process would run until the platform kills it.
    """

    def __init__(self) -> None:
        self._streams: set[_OpenStream] = set()
        self._ends_at: float | None = None

    @asynccontextmanager
    async def following(self, disconnect: asyncio.Event) -> AsyncGenerator[None]:
        """Set ``disconnect`` when it is this stream's turn, and cancel a stream that stays."""
        limit = asyncio.timeout(None)
        stream = _OpenStream(disconnect, limit)
        try:
            async with limit:
                self._streams.add(stream)
                if self._ends_at is not None:
                    self._end(stream, self._ends_at)
                yield
        except TimeoutError:
            if not limit.expired():
                raise
            logger.info("Cut off a stream that was still open at the end of the drain")
        finally:
            self._streams.discard(stream)

    def begin(self, seconds: float) -> None:
        """End every open stream within ``seconds``. A later call can only shorten the wait."""
        now = asyncio.get_running_loop().time()
        ends_at = now + seconds
        if self._ends_at is not None and self._ends_at <= ends_at:
            return
        self._ends_at = ends_at
        logger.info("Ending {} open streams within {:g} seconds", len(self._streams), seconds)
        for turn, stream in enumerate(self._streams):
            self._end(stream, now + seconds * turn / len(self._streams))

    def _end(self, stream: _OpenStream, at: float) -> None:
        if stream.limit.expired() or self._ends_at is None:
            return
        asyncio.get_running_loop().call_at(at, stream.disconnect.set)
        stream.limit.reschedule(self._ends_at + _LAST_LOOK_SECONDS)

    @contextmanager
    def on_stop_signals(self) -> Generator[None]:
        """Begin on ``SIGTERM``, and without a wait on Ctrl+C, next to what the server does then."""
        if threading.current_thread() is not threading.main_thread():
            yield
            return
        loop = asyncio.get_running_loop()
        replaced: dict[signal.Signals, Callable[[int, FrameType | None], object]] = {}
        try:
            for number, seconds in ((signal.SIGTERM, STREAM_DRAIN_SECONDS), (signal.SIGINT, 0.0)):
                previous = signal.getsignal(number)
                # Without a handler the signal ends the process, which must stay so.
                if not callable(previous):
                    continue
                # The loop hears of a signal through its wakeup descriptor and not through this
                # handler, so the one the server gave to the loop still runs.
                signal.signal(number, partial(self._heard, loop, seconds, previous))
                signal.siginterrupt(number, False)
                replaced[number] = previous
            yield
        finally:
            for number, previous in replaced.items():
                signal.signal(number, previous)

    def _heard(
        self,
        loop: asyncio.AbstractEventLoop,
        seconds: float,
        previous: Callable[[int, FrameType | None], object],
        signum: int,
        frame: FrameType | None,
    ) -> None:
        loop.call_soon_threadsafe(self.begin, seconds)
        previous(signum, frame)


stream_drain = StreamDrain()
