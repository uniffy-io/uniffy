"""A scripted Valkey for the shared subscriber connections: it answers when the test says so."""

import asyncio
from collections import deque

from valkey.exceptions import ConnectionError as ValkeyConnectionError


class Socket:
    """One connection of the scripted server. Commands queue until the server handles them."""

    def __init__(self, server: Server) -> None:
        self._server = server
        self._replies: asyncio.Queue[object] = asyncio.Queue()
        self.subscribed: set[bytes] = set()
        self.commands: list[tuple[str, bytes]] = []
        self.unhandled: deque[tuple[str, bytes]] = deque()

    async def connect(self) -> None:
        if self._server.refusing:
            raise ValkeyConnectionError("refused")

    async def disconnect(self, nowait: bool = False) -> None:
        self._replies.put_nowait(ValkeyConnectionError("closed"))

    async def send_command(self, command: str, *args: object, check_health: bool = True) -> None:
        if command == "CLIENT":
            self._replies.put_nowait(self._server.sockets.index(self) + 1)
        elif command == "PING":
            if not self._server.mute:
                self._replies.put_nowait([b"pong", b""])
        else:
            await self._server.sending.wait()
            for channel in args:
                assert isinstance(channel, bytes)
                self.commands.append((command, channel))
                self.unhandled.append((command, channel))
            if self._server.answering:
                self.answer(len(self.unhandled))

    async def read_response(
        self, timeout: float | None = None, disconnect_on_error: bool = True
    ) -> object:
        try:
            async with asyncio.timeout(timeout):
                reply = await self._replies.get()
        except TimeoutError:
            return None
        if isinstance(reply, Exception):
            raise reply
        return reply

    def answer(self, count: int = 1) -> None:
        for _ in range(count):
            command, channel = self.unhandled.popleft()
            if command == "SUBSCRIBE":
                self.subscribed.add(channel)
            else:
                self.subscribed.discard(channel)
            self._replies.put_nowait([command.lower().encode(), channel, len(self.subscribed)])

    def publish(self, channel: bytes, data: bytes) -> None:
        if channel in self.subscribed:
            self._replies.put_nowait([b"message", channel, data])

    def drop(self) -> None:
        self._replies.put_nowait(ValkeyConnectionError("reset by peer"))


class Server:
    def __init__(self) -> None:
        self.sockets: list[Socket] = []
        self.answering = True
        self.refusing = False
        self.mute = False
        self.sending = asyncio.Event()
        self.sending.set()

    def connection(self) -> Socket:
        self.sockets.append(Socket(self))
        return self.sockets[-1]
