"""A deploy ends the open streams of a backend process: real processes, real signals."""

import asyncio
import signal
import socket
import sys
from asyncio.subprocess import PIPE, Process
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from os import environ

from uniffy.tests.integration.internal.server.stream_process import (
    ATTENTIVE_PATH,
    DEAF_PATH,
    LAST_WORD,
    OPENED,
    READY_LINE,
    SHUT_DOWN_LINE,
)

_MODULE = "uniffy.tests.integration.internal.server.stream_process"
# Only stops a hung test.
HANG_SECONDS = 30
# What a chunked HTTP/1.1 response ends with when the server finished it.
_COMPLETE = b"0\r\n\r\n"


class OpenStream:
    def __init__(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        self._reader = reader
        # Without a reference to its writer the connection closes.
        self._writer = writer

    async def rest(self) -> bytes:
        """What the server still sends until it closes the connection."""
        async with asyncio.timeout(HANG_SECONDS):
            return await self._reader.read()


class Backend:
    def __init__(self, process: Process, port: int) -> None:
        self.process = process
        self._port = port

    async def line(self) -> str:
        assert self.process.stdout is not None
        async with asyncio.timeout(HANG_SECONDS):
            return (await self.process.stdout.readline()).decode().strip()

    async def listening(self) -> None:
        """The app starts before the socket does."""
        async with asyncio.timeout(HANG_SECONDS):
            while True:
                try:
                    _, writer = await asyncio.open_connection("127.0.0.1", self._port)
                except ConnectionRefusedError:
                    await asyncio.sleep(0.02)
                else:
                    writer.close()
                    return

    async def open(self, path: str) -> OpenStream:
        reader, writer = await asyncio.open_connection("127.0.0.1", self._port)
        writer.write(f"GET {path} HTTP/1.1\r\nHost: test\r\n\r\n".encode())
        async with asyncio.timeout(HANG_SECONDS):
            await reader.readuntil(OPENED)
        return OpenStream(reader, writer)

    async def exit_code(self) -> int:
        async with asyncio.timeout(HANG_SECONDS):
            return await self.process.wait()


@asynccontextmanager
async def backend(drain_seconds: float) -> AsyncGenerator[Backend]:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    settings = {
        "UNIFFY_BACKEND_HOST": "127.0.0.1",
        "UNIFFY_BACKEND_PORT": str(port),
        "UNIFFY_BACKEND_PROCESSES": "1",
        "UNIFFY_BACKEND_DRAIN_SECONDS": str(drain_seconds),
    }
    process = await asyncio.create_subprocess_exec(
        sys.executable, "-m", _MODULE, env={**environ, **settings}, stdout=PIPE
    )
    server = Backend(process, port)
    try:
        assert await server.line() == READY_LINE
        await server.listening()
        yield server
    finally:
        if process.returncode is None:
            process.kill()
            await process.wait()


async def test_a_stop_ends_open_streams_and_then_shuts_the_app_down() -> None:
    async with backend(drain_seconds=0.2) as server:
        streams = [await server.open(ATTENTIVE_PATH) for _ in range(3)]

        server.process.send_signal(signal.SIGTERM)

        for ending in await asyncio.gather(*(stream.rest() for stream in streams)):
            assert LAST_WORD in ending
            assert ending.endswith(_COMPLETE)
        assert await server.line() == SHUT_DOWN_LINE
        assert await server.exit_code() == 0


async def test_a_stream_that_ignores_the_stop_is_cut_off() -> None:
    async with backend(drain_seconds=0.2) as server:
        stream = await server.open(DEAF_PATH)

        server.process.send_signal(signal.SIGTERM)

        ending = await stream.rest()
        assert LAST_WORD not in ending
        assert not ending.endswith(_COMPLETE)
        assert await server.line() == SHUT_DOWN_LINE
        assert await server.exit_code() == 0
