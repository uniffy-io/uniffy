"""A small pool of Valkey connections that carries the channel subscriptions of every stream."""

import asyncio
from collections import Counter
from collections.abc import Callable, Generator, Iterable
from contextlib import contextmanager
from itertools import batched

import valkey.asyncio as aioredis
from loguru import logger
from valkey.asyncio.connection import AbstractConnection
from valkey.exceptions import ConnectionError as ValkeyConnectionError
from valkey.exceptions import ValkeyError

from uniffy.core.json_codec import JSONDecodeError, loads
from uniffy.infrastructure.valkey.config import PUBSUB_CONNECTIONS, ValkeyConfig
from uniffy.infrastructure.valkey.metrics import (
    PUBSUB_CONNECTION_DROPS_TOTAL,
    PUBSUB_OPEN_CONNECTIONS,
    PUBSUB_SHARED_STREAMS,
)
from uniffy.infrastructure.valkey.subscription import Subscription

logger = logger.bind(component="infrastructure.valkey.subscribers")

_LINK_ERRORS = (ValkeyError, OSError, TimeoutError)

# A connection that is not back after this long ends its streams; their clients come back on a
# connection that works.
RECOVERY_SECONDS = 5.0
_FIRST_RETRY_SECONDS = 0.1
_LAST_RETRY_SECONDS = 1.0
# Clients load state on READY, so the streams of a recovered connection take turns.
READY_SPREAD_SECONDS = 4.0
# After a failure new streams stay on connections that work instead of opening another one.
REOPEN_AFTER_SECONDS = 30.0

PING_SECONDS = 5.0
# An answer that arrived while the event loop was busy is read before the socket counts as dead.
_LAST_LOOK_SECONDS = 1.0
_COMMAND_CHANNELS = 1000
# Consumers get a turn after this many messages, so a burst does not fill the queue of a fast one.
_MESSAGES_PER_TURN = 64
_CLOSE_TIMEOUT_SECONDS = 3.0

_MESSAGE = b"message"
_ANSWERS = (b"subscribe", b"unsubscribe")


class _Link:
    """One live socket: the channels asked for on it and what Valkey has answered so far."""

    def __init__(self, connection: AbstractConnection) -> None:
        self.restored = asyncio.Event()
        self.client_id = 0
        self._connection = connection
        self._subscribed: set[bytes] = set()
        self._unanswered: Counter[bytes] = Counter()
        self._restoring: set[bytes] = set()

    async def open(self) -> None:
        await self._connection.connect()
        await self._connection.send_command("CLIENT", "ID", check_health=False)
        self.client_id = await self._connection.read_response()
        PUBSUB_OPEN_CONNECTIONS.inc()

    async def close(self) -> None:
        if self.client_id:
            PUBSUB_OPEN_CONNECTIONS.dec()
        await self._connection.disconnect(nowait=True)

    def carries(self, channel: bytes) -> bool:
        """Whether every message published to ``channel`` from here on reaches this socket."""
        return channel in self._subscribed and channel not in self._unanswered

    def restore(self, channels: Iterable[bytes]) -> None:
        self._restoring = set(channels)
        if not self._restoring:
            self.restored.set()

    async def follow(self, changed: Iterable[bytes], wanted: dict[bytes, set[Subscription]]) -> None:
        leaving = [c for c in changed if c not in wanted and c in self._subscribed]
        joining = [c for c in changed if c in wanted and c not in self._subscribed]
        # Recorded before the first send: a stream that joins while this waits on the socket must
        # not count on a channel that is about to go.
        self._subscribed.difference_update(leaving)
        self._subscribed.update(joining)
        self._unanswered.update(leaving)
        self._unanswered.update(joining)
        for command, channels in (("UNSUBSCRIBE", leaving), ("SUBSCRIBE", joining)):
            for batch in batched(channels, _COMMAND_CHANNELS, strict=False):
                await self._connection.send_command(command, *batch, check_health=False)

    def answered(self, channel: bytes) -> None:
        self._unanswered[channel] -= 1
        if self._unanswered[channel] <= 0:
            del self._unanswered[channel]
            self._restoring.discard(channel)
            if not self._restoring:
                self.restored.set()

    async def ping(self) -> None:
        await self._connection.send_command("PING", check_health=False)

    async def read(self) -> object:
        """The next reply, or an error once a ping stays unanswered."""
        for patience in (PING_SECONDS, PING_SECONDS, _LAST_LOOK_SECONDS):
            reply = await self._connection.read_response(timeout=patience, disconnect_on_error=False)
            if reply is not None:
                return reply
        raise ValkeyConnectionError("Valkey stopped answering")


class _SharedConnection:
    """Keeps one connection subscribed to exactly the channels its streams want."""

    def __init__(
        self, new_connection: Callable[[], AbstractConnection], on_failure: Callable[[], None]
    ) -> None:
        self.down = False
        self._new_connection = new_connection
        self._on_failure = on_failure
        self._streams: set[Subscription] = set()
        # The wanted set: a channel is subscribed as long as a stream here listens to it.
        self._routes: dict[bytes, set[Subscription]] = {}
        self._changed: set[bytes] = set()
        self._woken = asyncio.Event()
        self._link: _Link | None = None
        self.task = asyncio.create_task(self._run(), name="valkey-subscriber")

    @property
    def load(self) -> int:
        return len(self._streams)

    def add(self, stream: Subscription) -> None:
        self._streams.add(stream)
        for channel in stream.channels:
            self._routes.setdefault(channel, set()).add(stream)
            if self._link is not None and self._link.carries(channel):
                stream.confirm(channel)
            else:
                self._changed.add(channel)
                self._woken.set()

    def remove(self, stream: Subscription) -> None:
        self._streams.discard(stream)
        for channel in stream.channels:
            listeners = self._routes[channel]
            listeners.discard(stream)
            if not listeners:
                del self._routes[channel]
                self._changed.add(channel)
                self._woken.set()

    def fail_streams(self, reason: str) -> None:
        for stream in self._streams:
            stream.fail(reason)

    def close_streams(self) -> None:
        for stream in self._streams:
            stream.close()

    async def _run(self) -> None:
        loop = asyncio.get_running_loop()
        give_up_at = loop.time() + RECOVERY_SECONDS
        pause = _FIRST_RETRY_SECONDS
        while True:
            # The client reconnects on its own only by sending again, which would hide the gap
            # from the streams, so every attempt starts from a fresh connection.
            link = self._link = _Link(self._new_connection())
            failure: BaseException | None = None
            try:
                await self._serve(link, give_up_at)
            except* _LINK_ERRORS as failures:
                failure = failures.exceptions[0]
            finally:
                self._link = None
                await link.close()

            if link.restored.is_set():
                PUBSUB_CONNECTION_DROPS_TOTAL.inc()
                logger.warning(
                    "Subscriber connection {} dropped with {} streams: {}",
                    link.client_id,
                    self.load,
                    failure,
                )
                give_up_at = loop.time() + RECOVERY_SECONDS
                pause = _FIRST_RETRY_SECONDS
            self.down = True
            self._on_failure()
            for turn, stream in enumerate(self._streams):
                stream.interrupt(READY_SPREAD_SECONDS * turn / self.load)
            if loop.time() + pause >= give_up_at:
                logger.error("Subscriber connection lost, ending {} streams: {}", self.load, failure)
                return
            await asyncio.sleep(pause)
            pause = min(pause * 2, _LAST_RETRY_SECONDS)

    async def _serve(self, link: _Link, give_up_at: float) -> None:
        async with asyncio.timeout_at(give_up_at):
            await link.open()
        async with asyncio.TaskGroup() as tasks:
            tasks.create_task(self._read(link))
            tasks.create_task(self._write(link))
            async with asyncio.timeout_at(give_up_at):
                await link.restored.wait()
            self.down = False
            logger.info("Subscriber connection {} open, streams: {}", link.client_id, self.load)

    async def _write(self, link: _Link) -> None:
        """The only sender on the socket, so commands for one channel never cross."""
        self._changed = set(self._routes)
        link.restore(self._changed)
        while True:
            self._woken.clear()
            changed, self._changed = self._changed, set()
            await link.follow(changed, self._routes)
            try:
                async with asyncio.timeout(PING_SECONDS):
                    await self._woken.wait()
            except TimeoutError:
                await link.ping()

    async def _read(self, link: _Link) -> None:
        handled = 0
        while True:
            match await link.read():
                case [kind, channel, data] if kind == _MESSAGE:
                    self._deliver(channel, data)
                case [kind, channel, _] if kind in _ANSWERS:
                    link.answered(channel)
                    if link.carries(channel):
                        for stream in self._routes.get(channel, ()):
                            stream.confirm(channel)
            handled += 1
            if handled % _MESSAGES_PER_TURN == 0:
                await asyncio.sleep(0)

    def _deliver(self, channel: bytes, data: bytes) -> None:
        listeners = self._routes.get(channel)
        if not listeners:
            return
        try:
            payload = loads(data)
        except JSONDecodeError:
            payload = None
        if not isinstance(payload, dict):
            logger.warning("Invalid message on channel {}", channel)
            return
        for stream in listeners:
            stream.push(payload)


class SubscriberPool:
    """Places each stream on one of a few connections of one event loop.

    A stream keeps all its channels on one connection, so its messages arrive in publish order.
    Connections open with the first stream that needs them and close with their last.
    """

    def __init__(self, limit: int, new_connection: Callable[[], AbstractConnection]) -> None:
        self._limit = limit
        self._new_connection = new_connection
        self._connections: list[_SharedConnection] = []
        self._tasks: set[asyncio.Task[None]] = set()
        self._reopen_at = 0.0

    @contextmanager
    def subscription(self, channels: Iterable[str], *, takes_ready: bool) -> Generator[Subscription]:
        """Leaving is synchronous, so a cancelled stream never stays subscribed."""
        stream = Subscription((channel.encode() for channel in channels), takes_ready=takes_ready)
        connection = self._place()
        connection.add(stream)
        PUBSUB_SHARED_STREAMS.inc()
        try:
            yield stream
        finally:
            PUBSUB_SHARED_STREAMS.dec()
            connection.remove(stream)
            if not connection.load:
                self._forget(connection)
                connection.task.cancel()

    async def close(self) -> None:
        """End every stream and close the sockets."""
        for connection in self._connections:
            connection.close_streams()
            connection.task.cancel()
        self._connections.clear()
        if self._tasks:
            await asyncio.wait(self._tasks, timeout=_CLOSE_TIMEOUT_SECONDS)

    def _place(self) -> _SharedConnection:
        working = [connection for connection in self._connections if not connection.down]
        if len(self._connections) < self._limit and (
            not working or asyncio.get_running_loop().time() >= self._reopen_at
        ):
            return self._open()
        return min(working or self._connections, key=lambda connection: connection.load)

    def _open(self) -> _SharedConnection:
        connection = _SharedConnection(self._new_connection, self._hold_off)
        self._connections.append(connection)
        self._tasks.add(connection.task)

        def ended(task: asyncio.Task[None]) -> None:
            self._tasks.discard(task)
            self._forget(connection)
            # Whatever stopped the task, nobody may keep waiting on it.
            connection.fail_streams("The subscriber connection was lost")
            if not task.cancelled() and (error := task.exception()) is not None:
                logger.opt(exception=error).error("Subscriber connection crashed")

        connection.task.add_done_callback(ended)
        return connection

    def _hold_off(self) -> None:
        self._reopen_at = asyncio.get_running_loop().time() + REOPEN_AFTER_SECONDS

    def _forget(self, connection: _SharedConnection) -> None:
        if connection in self._connections:
            self._connections.remove(connection)


# A pool belongs to the loop that opened its sockets. A restarted worker runs a fresh loop, so only
# the running loop's pool is kept and earlier loops can be freed.
_loop_pool: tuple[asyncio.AbstractEventLoop, SubscriberPool] | None = None


def new_subscriber_connection() -> AbstractConnection:
    config = ValkeyConfig.from_env()
    return aioredis.ConnectionPool.from_url(
        config.to_url(), **config.to_subscriber_kwargs()
    ).make_connection()


def subscriber_pool() -> SubscriberPool:
    global _loop_pool
    loop = asyncio.get_running_loop()
    if _loop_pool is None or _loop_pool[0] is not loop:
        _loop_pool = (loop, SubscriberPool(PUBSUB_CONNECTIONS, new_subscriber_connection))
    return _loop_pool[1]


async def close_subscriber_pool() -> None:
    global _loop_pool
    held, _loop_pool = _loop_pool, None
    if held is not None and held[0] is asyncio.get_running_loop():
        await held[1].close()
