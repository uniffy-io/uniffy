"""One stream's place on a shared Valkey subscriber connection."""

import asyncio
from collections import deque
from collections.abc import Iterable
from enum import Enum, auto
from typing import Any

from uniffy.core.errors import UnavailableError
from uniffy.infrastructure.valkey.metrics import PUBSUB_FULL_QUEUES_TOTAL

# A stream this many messages behind catches up faster by loading the current state.
QUEUE_LIMIT = 2000


class SubscriptionSignal(Enum):
    READY = auto()
    CLOSED = auto()


class SubscriptionLostError(UnavailableError):
    """The stream misses messages and has no other way to hear about it."""


class Subscription:
    """Hands one consumer the messages of its channels in order.

    READY promises that every later message arrives. When that promise breaks, the consumer gets a
    new READY behind everything that did arrive, or an error if it did not ask for READY.
    """

    def __init__(self, channels: Iterable[bytes], *, takes_ready: bool) -> None:
        self.channels = frozenset(channels)
        self._takes_ready = takes_ready
        self._unconfirmed = set(self.channels)
        self._messages: deque[dict[str, Any] | SubscriptionSignal] = deque()
        self._ready_delay = 0.0
        self._ready_due: float | None = None
        self._live = False
        self._lost: str | None = None
        self._closed = False
        self._woken = asyncio.Event()

    def confirm(self, channel: bytes) -> None:
        """Valkey answered that ``channel`` is subscribed on the current connection."""
        if channel not in self._unconfirmed:
            return
        self._unconfirmed.discard(channel)
        if self._unconfirmed:
            return
        # A READY already due keeps its time, or a connection that keeps dropping would put it off
        # forever.
        if self._ready_due is None:
            self._ready_due = asyncio.get_running_loop().time() + self._ready_delay
        self._woken.set()

    def push(self, payload: dict[str, Any]) -> None:
        if self._closed or self._lost is not None:
            return
        if len(self._messages) >= QUEUE_LIMIT:
            PUBSUB_FULL_QUEUES_TOTAL.inc()
            self._messages.clear()
            if self._live and not self._takes_ready:
                self.fail("The stream fell too far behind")
                return
            # A READY that is still due covers these messages as well.
            if self._live and not self._unconfirmed and self._ready_due is None:
                self._messages.append(SubscriptionSignal.READY)
        self._messages.append(payload)
        self._woken.set()

    def interrupt(self, ready_delay: float) -> None:
        """The connection dropped: messages are missing until every channel is confirmed again."""
        if self._live and not self._takes_ready:
            self.fail("The subscriber connection dropped")
            return
        self._unconfirmed = set(self.channels)
        if self._live:
            self._ready_delay = ready_delay
        else:
            # The first READY goes in front of the queue, so no gap may stay behind it.
            self._messages.clear()

    def fail(self, reason: str) -> None:
        self._lost = reason
        self._woken.set()

    def close(self) -> None:
        self._closed = True
        self._woken.set()

    async def receive(self, timeout: float) -> dict[str, Any] | SubscriptionSignal | None:
        """The next message or signal, or ``None`` when ``timeout`` seconds pass without one."""
        loop = asyncio.get_running_loop()
        deadline = loop.time() + timeout
        while True:
            now = loop.time()
            item = self._next(now)
            if item is not None or now >= deadline:
                return item
            self._woken.clear()
            wake_at = deadline
            if self._ready_due is not None and not self._unconfirmed:
                wake_at = min(deadline, self._ready_due)
            try:
                async with asyncio.timeout_at(wake_at):
                    await self._woken.wait()
            except TimeoutError:
                continue

    def _next(self, now: float) -> dict[str, Any] | SubscriptionSignal | None:
        if self._closed:
            return SubscriptionSignal.CLOSED
        if self._lost is not None:
            raise SubscriptionLostError(self._lost)
        if self._ready_due is not None and not self._unconfirmed and now >= self._ready_due:
            self._ready_due = None
            if self._live:
                # State loaded on READY must be newer than every message handed out before it.
                self._messages.append(SubscriptionSignal.READY)
            else:
                self._messages.appendleft(SubscriptionSignal.READY)
                self._live = True
        return self._messages.popleft() if self._live and self._messages else None
