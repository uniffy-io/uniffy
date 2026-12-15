"""Access logging for the FastAPI routes, matching the ConnectRPC interceptor format."""

import re
import time

from fastapi import FastAPI
from fastapi.routing import APIRoute
from loguru import logger
from prometheus_client import Counter, Histogram
from starlette.requests import cookie_parser
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from uniffy.core.auth.cookies import resolve_asset_cookie_config
from uniffy.core.auth.http import AUTHENTICATED_USER_STATE
from uniffy.core.auth.tokens import decode_access_token, decode_asset_read_token
from uniffy.infrastructure.observability.logger import AccessLog
from uniffy.transport.rpc import http_version_var

logger = logger.bind(component="transport.http")
access_log = AccessLog("transport.http")

HTTP_REQUESTS_TOTAL = Counter(
    "uniffy_http_requests_total",
    "Total HTTP requests",
    ["method", "path", "status"],
)

HTTP_REQUEST_DURATION = Histogram(
    "uniffy_http_request_duration_seconds",
    "HTTP request duration in seconds",
    ["method", "path"],
)

# UUIDs collapse to `:id` so Prometheus path labels stay bounded.
_UUID_PATTERN = re.compile(
    r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
)

_ACCESS_DENIED = (401, 403)


def _normalize_path(path: str) -> str:
    return _UUID_PATTERN.sub(":id", path)


def _user_id(scope: Scope) -> str:
    authenticated = scope.get("state", {}).get(AUTHENTICATED_USER_STATE)
    if authenticated is not None:
        return str(authenticated)
    # Denied or public requests: decode only, the route's dependency owns the gate.
    authorization = ""
    cookie = ""
    for name, value in scope["headers"]:
        if name == b"authorization":
            authorization = value.decode("latin-1")
        elif name == b"cookie":
            cookie = value.decode("latin-1")
    if authorization.startswith("Bearer "):
        token, decode = authorization[7:], decode_access_token
    else:
        token = cookie_parser(cookie).get(resolve_asset_cookie_config().name, "") if cookie else ""
        decode = decode_asset_read_token
    if not token:
        return "unauthenticated"
    try:
        return decode(token).get("sub", "unauthenticated")
    except Exception:
        return "unauthenticated"


class AccessLogMiddleware:
    """Raw ASGI: BaseHTTPMiddleware moves every request through an anyio task group and
    memory streams, which costs more than a whole thumbnail read.

    Duration is time to the response start, so a long media stream reads as its
    first byte, not its transfer.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":  # noqa: PLR2004
            await self.app(scope, receive, send)
            return

        scope.setdefault("state", {})
        start = time.perf_counter()
        started = False

        async def send_with_log(message: Message) -> None:
            nonlocal started
            if message["type"] == "http.response.start" and not started:  # noqa: PLR2004
                started = True
                self._record(scope, message["status"], time.perf_counter() - start)
            await send(message)

        try:
            await self.app(scope, receive, send_with_log)
        except Exception as e:
            if started:
                raise
            duration = time.perf_counter() - start
            path = scope["path"]
            normalized = _normalize_path(path)
            HTTP_REQUESTS_TOTAL.labels(method=scope["method"], path=normalized, status="500").inc()
            HTTP_REQUEST_DURATION.labels(method=scope["method"], path=normalized).observe(duration)
            # The path is an argument, never part of the format string: it may carry braces.
            logger.error(
                "error {}",
                path,
                user_id=_user_id(scope),
                duration_ms=round(duration * 1000),
                http=http_version_var.get(),
                error_type=type(e).__name__,
                error_message=str(e),
            )
            raise

    @staticmethod
    def _record(scope: Scope, status: int, duration: float) -> None:
        path = scope["path"]
        normalized = _normalize_path(path)
        HTTP_REQUESTS_TOTAL.labels(method=scope["method"], path=normalized, status=str(status)).inc()
        HTTP_REQUEST_DURATION.labels(method=scope["method"], path=normalized).observe(duration)
        fields = {
            "user_id": _user_id(scope),
            "duration_ms": round(duration * 1000),
            "http": http_version_var.get(),
            "status_code": status,
        }
        if status in _ACCESS_DENIED:
            logger.warning("access denied {}", path, **fields)
        else:
            access_log.info(f"access {path}", **fields)


def setup_request_logging(app: FastAPI) -> None:
    """Attach the access log and a stable operation-id generator."""
    app.add_middleware(AccessLogMiddleware)

    def custom_generate_unique_id(route: APIRoute):
        return f"{route.tags[0] if route.tags else 'default'}.{route.name}"

    app.router.generate_unique_id_function = custom_generate_unique_id
