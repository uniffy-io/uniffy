"""Request context, CORS and security headers for every route in one raw ASGI pass."""

from __future__ import annotations

from collections.abc import Iterable

from starlette.datastructures import Headers
from starlette.middleware.cors import CORSMiddleware
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from uniffy.core.audit.request_context import bind_request_context, reset_request_context
from uniffy.transport.rpc import http_version_var

SECURITY_HEADERS: tuple[tuple[bytes, bytes], ...] = (
    (b"strict-transport-security", b"max-age=63072000; includeSubDomains; preload"),
    (b"x-content-type-options", b"nosniff"),
    (b"x-frame-options", b"SAMEORIGIN"),
    (b"content-security-policy", b"frame-ancestors 'self'"),
    (b"cross-origin-opener-policy", b"same-origin"),
    (b"cross-origin-resource-policy", b"same-origin"),
    (b"referrer-policy", b"no-referrer"),
    (b"server", b"uniffy"),
)

_ALLOW_ORIGIN = b"access-control-allow-origin"
_VARY = b"vary"


class EdgeMiddleware:
    """Raw ASGI so long-lived streams pass untouched; one wrapper instead of a stack of four.

    CORS policy stays with Starlette: preflights are answered by its middleware and
    origins are matched by its ``is_allowed_origin``. Only the header writes on
    ordinary responses run here, producing the same headers Starlette would.
    """

    def __init__(self, app: ASGIApp, *, cors_origins: Iterable[str]) -> None:
        self.app = app
        self.cors = CORSMiddleware(
            app,
            allow_origins=list(cors_origins),
            allow_credentials=True,
            allow_methods=["*"],
            allow_headers=["*"],
            expose_headers=["*"],
        )
        self._cors_headers = tuple(
            (name.lower().encode("latin-1"), value.encode("latin-1"))
            for name, value in self.cors.simple_headers.items()
        )
        self._cors_header_names = frozenset(name for name, _ in self._cors_headers)
        self._echo_any_origin = self.cors.allow_all_origins and self.cors.allow_credentials

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":  # noqa: PLR2004
            await self.app(scope, receive, send)
            return

        http_version_var.set(scope.get("http_version", "unknown"))
        context = bind_request_context(scope)
        try:
            origin: bytes | None = None
            preflight = False
            for name, value in scope["headers"]:
                if name == b"origin" and origin is None:
                    origin = value
                elif name == b"access-control-request-method":
                    preflight = True

            if origin is not None and preflight and scope["method"] == "OPTIONS":  # noqa: PLR2004
                response = self.cors.preflight_response(request_headers=Headers(scope=scope))
                await response(scope, receive, self._security_send(send))
                return

            await self.app(scope, receive, self._response_send(send, origin))
        finally:
            reset_request_context(context)

    def _security_send(self, send: Send) -> Send:
        async def send_with_security(message: Message) -> None:
            if message["type"] == "http.response.start":  # noqa: PLR2004
                message["headers"] = _with_security_headers(list(message.get("headers", ())))
            await send(message)

        return send_with_security

    def _response_send(self, send: Send, origin: bytes | None) -> Send:
        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":  # noqa: PLR2004
                headers = self._with_cors_headers(list(message.get("headers", ())), origin)
                message["headers"] = _with_security_headers(headers)
            await send(message)

        return send_with_headers

    def _with_cors_headers(
        self, headers: list[tuple[bytes, bytes]], origin: bytes | None
    ) -> list[tuple[bytes, bytes]]:
        replaced = {_VARY}
        added: list[tuple[bytes, bytes]] = []
        if origin is not None:
            replaced |= self._cors_header_names
            explicit = self._echo_any_origin or (
                not self.cors.allow_all_origins
                and self.cors.is_allowed_origin(origin=origin.decode("latin-1"))
            )
            if explicit:
                replaced.add(_ALLOW_ORIGIN)
                added.extend(header for header in self._cors_headers if header[0] != _ALLOW_ORIGIN)
                added.append((_ALLOW_ORIGIN, origin))
            else:
                added.extend(self._cors_headers)
        vary = [value for name, value in headers if name == _VARY]
        vary.append(b"Origin")
        added.append((_VARY, b", ".join(vary)))
        return [header for header in headers if header[0] not in replaced] + added


def _with_security_headers(headers: list[tuple[bytes, bytes]]) -> list[tuple[bytes, bytes]]:
    existing = {name.lower() for name, _ in headers}
    headers.extend(header for header in SECURITY_HEADERS if header[0] not in existing)
    return headers


__all__ = ["SECURITY_HEADERS", "EdgeMiddleware"]
