"""A backend process whose streams never end by themselves, for tests that send it real signals.

Runs the production server settings and the middleware every streaming method has. Only the
application behind them is replaced, because these streams need no database or Valkey.
"""

import asyncio

from starlette.types import ASGIApp, Receive, Scope, Send

from uniffy.core.streaming.disconnect import StreamDisconnectMiddleware, get_disconnect_event
from uniffy.core.streaming.drain import stream_drain
from uniffy.transport.server import backend_server

READY_LINE = "ready"
SHUT_DOWN_LINE = "shut down"

ATTENTIVE_PATH = "/attentive"
DEAF_PATH = "/deaf"
OPENED = b"opened"
LAST_WORD = b"last word"


async def _stream(scope: Scope, receive: Receive, send: Send) -> None:
    await receive()
    disconnect = get_disconnect_event()
    assert disconnect is not None
    await send({"type": "http.response.start", "status": 200, "headers": []})
    await send({"type": "http.response.body", "body": OPENED, "more_body": True})
    while scope["path"] == DEAF_PATH or not disconnect.is_set():
        await asyncio.sleep(0.02)
    await send({"type": "http.response.body", "body": LAST_WORD})


async def _lifespan(receive: Receive, send: Send) -> None:
    await receive()
    await send({"type": "lifespan.startup.complete"})
    with stream_drain.on_stop_signals():
        print(READY_LINE, flush=True)
        await receive()
    print(SHUT_DOWN_LINE, flush=True)
    await send({"type": "lifespan.shutdown.complete"})


def create_app() -> ASGIApp:
    streams = StreamDisconnectMiddleware(_stream)

    async def app(scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "lifespan":  # noqa: PLR2004 - ASGI scope type
            await _lifespan(receive, send)
        else:
            await streams(scope, receive, send)

    return app


if __name__ == "__main__":
    backend_server(f"{__spec__.name}:create_app").serve()
