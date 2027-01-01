"""The HTTP server of the backend process."""

from granian import Granian
from granian.constants import HTTPModes, Interfaces, Loops
from granian.http import HTTP2Settings
from granian.log import LogLevels

from uniffy.core import env


def backend_server(target: str) -> Granian:
    """The HTTP server with its production settings, serving the app factory ``target`` names."""
    return Granian(
        target=target,
        address=env.text("UNIFFY_BACKEND_HOST", "0.0.0.0"),
        port=env.integer("UNIFFY_BACKEND_PORT", 8000),
        interface=Interfaces.ASGI,
        workers=env.integer("UNIFFY_BACKEND_PROCESSES", 1),
        http=HTTPModes.auto,
        http2_settings=HTTP2Settings(
            max_concurrent_streams=128,
            max_headers_size=65536,
            max_frame_size=16384,
        ),
        log_level=LogLevels.warning,
        log_access=False,
        factory=True,
        loop=Loops.auto,
    )
