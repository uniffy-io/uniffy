"""The commands a shared connection sends, against a server that answers when it is told to."""

import asyncio
from collections.abc import AsyncIterator, Callable

import pytest

from uniffy.infrastructure.valkey import subscribers
from uniffy.infrastructure.valkey.subscribers import SubscriberPool
from uniffy.infrastructure.valkey.subscription import (
    Subscription,
    SubscriptionLostError,
    SubscriptionSignal,
)
from uniffy.tests.unit.infrastructure.valkey.scripted_server import Server

READY = SubscriptionSignal.READY


async def until(condition: Callable[[], object]) -> None:
    async with asyncio.timeout(10):
        while not condition():
            await asyncio.sleep(0)


async def settle() -> None:
    """Let everything run that can run without the server."""
    for _ in range(50):
        await asyncio.sleep(0)


async def event(stream: Subscription) -> object:
    async with asyncio.timeout(10):
        while (received := await stream.receive(1)) is None:
            pass
        return received


@pytest.fixture
async def server(monkeypatch: pytest.MonkeyPatch) -> Server:
    monkeypatch.setattr(subscribers, "_FIRST_RETRY_SECONDS", 0.0)
    monkeypatch.setattr(subscribers, "READY_SPREAD_SECONDS", 0.0)
    return Server()


@pytest.fixture
async def pool(server: Server) -> AsyncIterator[SubscriberPool]:
    pool = SubscriberPool(1, server.connection)
    yield pool
    await pool.close()


async def test_a_stream_that_joins_while_its_channel_is_leaving_waits_for_the_new_answer(
    server: Server, pool: SubscriberPool, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(subscribers, "_COMMAND_CHANNELS", 1)
    with pool.subscription(["held"], takes_ready=True):
        with pool.subscription(["a", "b"], takes_ready=True) as leaving:
            assert await event(leaving) is READY
        [socket] = server.sockets
        server.answering = False
        server.sending.clear()
        await settle()
        # The writer waits on the socket with both commands still to go.
        with pool.subscription(["a", "b"], takes_ready=True) as joining:
            assert await joining.receive(0) is None
            server.sending.set()
            await until(lambda: len(socket.unhandled) == 4)
            for channel in (b"a", b"b"):
                sent = [command for command, name in socket.commands if name == channel]
                assert sent == ["SUBSCRIBE", "UNSUBSCRIBE", "SUBSCRIBE"]

            socket.answer(3)
            await settle()
            assert await joining.receive(0) is None
            socket.answer()
            assert await event(joining) is READY
            assert socket.subscribed == {b"held", b"a", b"b"}


async def test_the_answer_to_an_earlier_subscribe_does_not_confirm_a_later_one(
    server: Server, pool: SubscriberPool
) -> None:
    with pool.subscription(["held"], takes_ready=True) as holder:
        assert await event(holder) is READY
        [socket] = server.sockets
        server.answering = False
        with pool.subscription(["a"], takes_ready=True):
            await until(lambda: len(socket.unhandled) == 1)
        await until(lambda: len(socket.unhandled) == 2)
        with pool.subscription(["a"], takes_ready=True) as last:
            await until(lambda: len(socket.unhandled) == 3)
            for _ in range(2):
                socket.answer()
                await settle()
                assert await last.receive(0) is None
            socket.answer()
            assert await event(last) is READY


async def test_a_subscribe_that_fails_halfway_starts_over_before_ready(
    server: Server, pool: SubscriberPool
) -> None:
    server.answering = False
    with pool.subscription(["a", "b", "c"], takes_ready=True) as stream:
        await until(lambda: server.sockets and len(server.sockets[0].unhandled) == 3)
        server.sockets[0].answer(2)
        server.sockets[0].drop()
        await until(lambda: len(server.sockets) == 2 and len(server.sockets[1].unhandled) == 3)
        server.sockets[1].answer(2)
        await settle()
        assert await stream.receive(0) is None
        server.sockets[1].answer()
        assert await event(stream) is READY
        assert await stream.receive(0) is None


async def test_streams_that_leave_during_a_reconnect_are_not_subscribed_again(
    server: Server, pool: SubscriberPool
) -> None:
    with pool.subscription(["held"], takes_ready=True) as holder:
        assert await event(holder) is READY
        with pool.subscription(["gone"], takes_ready=True) as leaving:
            assert await event(leaving) is READY
            server.refusing = True
            server.sockets[0].drop()
            await until(lambda: len(server.sockets) > 1)
        with pool.subscription(["came"], takes_ready=True) as joining:
            assert await joining.receive(0) is None
            server.refusing = False
            assert await event(joining) is READY
            assert server.sockets[-1].subscribed == {b"held", b"came"}
        assert await event(holder) is READY


async def test_a_socket_that_stops_answering_counts_as_dropped(
    server: Server, pool: SubscriberPool, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(subscribers, "PING_SECONDS", 0.05)
    monkeypatch.setattr(subscribers, "_LAST_LOOK_SECONDS", 0.05)
    with pool.subscription(["a"], takes_ready=True) as stream:
        assert await event(stream) is READY
        await asyncio.sleep(0.3)
        assert len(server.sockets) == 1

        server.mute = True
        assert await event(stream) is READY
        assert len(server.sockets) > 1


async def test_a_message_is_decoded_once_and_shared(server: Server, pool: SubscriberPool) -> None:
    with (
        pool.subscription(["a"], takes_ready=True) as first,
        pool.subscription(["a"], takes_ready=True) as second,
    ):
        for stream in (first, second):
            assert await event(stream) is READY
        for data in (b"not json", b"[1]", b"\xff", b'{"number":1}'):
            server.sockets[0].publish(b"a", data)

        received = await event(first)
        assert received == {"number": 1}
        assert await event(second) is received


async def test_a_new_stream_goes_to_the_connection_with_the_fewest_streams(server: Server) -> None:
    pool = SubscriberPool(2, server.connection)
    try:
        with (
            pool.subscription(["a"], takes_ready=True),
            pool.subscription(["b"], takes_ready=True),
            pool.subscription(["c"], takes_ready=True),
        ):
            assert [connection.load for connection in pool._connections] == [2, 1]
            with pool.subscription(["d"], takes_ready=True):
                assert [connection.load for connection in pool._connections] == [2, 2]
    finally:
        await pool.close()


@pytest.mark.parametrize(("hold_off", "connections"), [(30.0, 1), (0.0, 2)])
async def test_after_a_failure_new_streams_share_a_working_connection_for_a_while(
    server: Server, monkeypatch: pytest.MonkeyPatch, hold_off: float, connections: int
) -> None:
    monkeypatch.setattr(subscribers, "REOPEN_AFTER_SECONDS", hold_off)
    pool = SubscriberPool(2, server.connection)
    try:
        with pool.subscription(["works"], takes_ready=True) as working:
            assert await event(working) is READY
            monkeypatch.setattr(subscribers, "RECOVERY_SECONDS", 0.05)
            server.refusing = True
            with (
                pool.subscription(["fails"], takes_ready=True) as failing,
                pytest.raises(SubscriptionLostError),
            ):
                await event(failing)
            server.refusing = False
            with pool.subscription(["returns"], takes_ready=True) as returning:
                assert await event(returning) is READY
                assert len(pool._connections) == connections
    finally:
        await pool.close()
