"""Per-tier Valkey connection profiles. The server and the login come from env; timeouts are
constants.
"""

from dataclasses import dataclass
from typing import Any
from urllib.parse import quote

from valkey.exceptions import ConnectionError as ValkeyConnectionError
from valkey.exceptions import TimeoutError as ValkeyTimeoutError

from uniffy.core import env
from uniffy.vendor.arq.connections import ValkeySettings

_PUBSUB_SOCKET_CONNECT_TIMEOUT = 5
_PUBSUB_SOCKET_TIMEOUT = 5
_PUBSUB_HEALTH_CHECK_INTERVAL = 30
_PUBSUB_RETRY_ERRORS = (
    ValkeyConnectionError,
    ValkeyTimeoutError,
    OSError,
    ConnectionResetError,
)

# Channel subscriptions of all streams in a process share this many connections.
PUBSUB_CONNECTIONS = max(1, env.integer("UNIFFY_VALKEY_PUBSUB_CONNECTIONS", 4))
# Short enough for a second attempt before the streams of a dropped connection are ended.
_SUBSCRIBER_SOCKET_CONNECT_TIMEOUT = 2

_OPS_SOCKET_CONNECT_TIMEOUT = 0.2
_OPS_SOCKET_TIMEOUT = 0.1
_OPS_MAX_CONNECTIONS = env.integer("UNIFFY_VALKEY_OPS_MAX_CONNECTIONS", 10)

_BINARY_SOCKET_CONNECT_TIMEOUT = 0.2
_BINARY_SOCKET_TIMEOUT = 0.15
_BINARY_MAX_CONNECTIONS = env.integer("UNIFFY_VALKEY_BINARY_MAX_CONNECTIONS", 10)

_STREAMS_SOCKET_CONNECT_TIMEOUT = 2.0
_STREAMS_SOCKET_TIMEOUT = 30.0
_STREAMS_HEALTH_CHECK_INTERVAL = 30
# Each concurrent agent-run subscriber pins one connection for up to SUBSCRIBE_BLOCK_MS;
# sizes the pool to the expected concurrent active runs per pod.
_STREAMS_MAX_CONNECTIONS = env.integer("UNIFFY_VALKEY_STREAMS_MAX_CONNECTIONS", 50)

_ARQ_CONN_TIMEOUT = 10
_ARQ_CONN_RETRIES = 5
_ARQ_CONN_RETRY_DELAY = 1.0


@dataclass
class ValkeyConfig:
    """Valkey connection configuration."""

    host: str
    port: int
    password: str
    database: int = 0
    # An ACL user. Without one the server signs in its default user.
    username: str | None = None

    @classmethod
    def from_env(cls) -> ValkeyConfig:
        return cls(
            host=env.text("UNIFFY_VALKEY_HOST", "localhost"),
            port=env.integer("UNIFFY_VALKEY_PORT", 6380),
            password=env.text("UNIFFY_VALKEY_PASSWORD", "uniffy-valkey-dev"),
            database=env.integer("UNIFFY_VALKEY_DATABASE", 0),
            username=env.optional("UNIFFY_VALKEY_USERNAME"),
        )

    def to_url(self) -> str:
        login = f"{quote(self.username or '', safe='')}:{quote(self.password, safe='')}"
        return f"valkey://{login}@{self.host}:{self.port}/{self.database}"

    def to_arq_valkey_settings(self) -> ValkeySettings:
        """ARQ ``ValkeySettings`` for the worker queue pool."""
        return ValkeySettings(
            host=self.host,
            port=self.port,
            username=self.username,
            password=self.password,
            database=self.database,
            conn_timeout=_ARQ_CONN_TIMEOUT,
            conn_retries=_ARQ_CONN_RETRIES,
            conn_retry_delay=_ARQ_CONN_RETRY_DELAY,
        )

    def to_pubsub_kwargs(self) -> dict[str, Any]:
        """``aioredis.from_url`` kwargs for the publisher and the pattern subscribers."""
        return {
            "decode_responses": True,
            "socket_connect_timeout": _PUBSUB_SOCKET_CONNECT_TIMEOUT,
            "socket_timeout": _PUBSUB_SOCKET_TIMEOUT,
            "socket_keepalive": True,
            "socket_keepalive_options": {},
            "retry_on_error": list(_PUBSUB_RETRY_ERRORS),
            "retry_on_timeout": True,
            "health_check_interval": _PUBSUB_HEALTH_CHECK_INTERVAL,
        }

    def to_subscriber_kwargs(self) -> dict[str, Any]:
        """Kwargs for the shared subscriber connections.

        No retries and no health check: the pool must see every drop to tell its streams.
        """
        return {
            "decode_responses": False,
            "socket_connect_timeout": _SUBSCRIBER_SOCKET_CONNECT_TIMEOUT,
            "socket_timeout": _PUBSUB_SOCKET_TIMEOUT,
            "socket_keepalive": True,
            "socket_keepalive_options": {},
            "retry_on_error": [],
            "retry_on_timeout": False,
            "health_check_interval": 0,
            "client_name": "uniffy-subscriber",
        }

    def to_ops_kwargs(self) -> dict[str, Any]:
        """``aioredis.from_url`` kwargs for the fail-fast ops client.

        Combined with the 150ms ``ops_call`` deadline guard, the worst-case wall
        time on a Valkey outage is bounded; callers fall through to PG.
        """
        return {
            "decode_responses": True,
            "socket_connect_timeout": _OPS_SOCKET_CONNECT_TIMEOUT,
            "socket_timeout": _OPS_SOCKET_TIMEOUT,
            "retry_on_error": [],
            "retry_on_timeout": False,
            "health_check_interval": 0,
            "max_connections": _OPS_MAX_CONNECTIONS,
        }

    def to_binary_kwargs(self) -> dict[str, Any]:
        """``aioredis.from_url`` kwargs for the binary-safe client that stores raw realtime bytes.

        No retries: a write must never be replayed onto an unverified replacement connection.
        """
        return {
            "decode_responses": False,
            "socket_connect_timeout": _BINARY_SOCKET_CONNECT_TIMEOUT,
            "socket_timeout": _BINARY_SOCKET_TIMEOUT,
            "retry_on_error": [],
            "retry_on_timeout": False,
            "health_check_interval": 0,
            "max_connections": _BINARY_MAX_CONNECTIONS,
        }

    def to_streams_kwargs(self) -> dict[str, Any]:
        """``aioredis.from_url`` kwargs for the streams client.

        The socket timeout must exceed the longest XREAD ``block`` the caller
        passes. No retries - an empty result is "no events this round".
        """
        return {
            "decode_responses": True,
            "socket_connect_timeout": _STREAMS_SOCKET_CONNECT_TIMEOUT,
            "socket_timeout": _STREAMS_SOCKET_TIMEOUT,
            "retry_on_error": [],
            "retry_on_timeout": False,
            "health_check_interval": _STREAMS_HEALTH_CHECK_INTERVAL,
            "max_connections": _STREAMS_MAX_CONNECTIONS,
        }
