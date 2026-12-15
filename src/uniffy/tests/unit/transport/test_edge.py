"""EdgeMiddleware must answer exactly as Starlette's CORSMiddleware plus the security headers."""

from __future__ import annotations

import itertools
from unittest.mock import AsyncMock

import pytest
from starlette.middleware.cors import CORSMiddleware
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from uniffy.core.audit.request_context import audit_ip_var, audit_user_agent_var
from uniffy.transport.edge import SECURITY_HEADERS, EdgeMiddleware
from uniffy.transport.rpc import http_version_var

ALLOWED = "https://app.example.com"
ORIGIN_POLICIES = [["*"], [ALLOWED], [ALLOWED, "https://admin.example.com"]]
REQUEST_HEADERS = [
    [],
    [(b"origin", ALLOWED.encode())],
    [(b"origin", b"https://evil.example.com")],
    [(b"origin", ALLOWED.encode()), (b"cookie", b"uniffy_asset=x")],
    [(b"origin", b"https://evil.example.com"), (b"origin", ALLOWED.encode())],
]
RESPONSE_HEADERS = [
    [(b"content-type", b"application/proto")],
    [(b"vary", b"Accept-Encoding"), (b"vary", b"Authorization")],
    [(b"access-control-allow-origin", b"https://upstream.example.com")],
    [(b"x-frame-options", b"DENY"), (b"access-control-expose-headers", b"x-one")],
]


def _responder(headers: list[tuple[bytes, bytes]]) -> ASGIApp:
    async def app(scope: Scope, receive: Receive, send: Send) -> None:
        await send({"type": "http.response.start", "status": 200, "headers": list(headers)})
        await send({"type": "http.response.body", "body": b"ok"})

    return app


def _with_security(app: ASGIApp) -> ASGIApp:
    async def secured(scope: Scope, receive: Receive, send: Send) -> None:
        async def send_wrapper(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = list(message.get("headers", []))
                existing = {name.lower() for name, _ in headers}
                headers.extend(h for h in SECURITY_HEADERS if h[0] not in existing)
                message["headers"] = headers
            await send(message)

        await app(scope, receive, send_wrapper)

    return secured


def _starlette_stack(app: ASGIApp, origins: list[str]) -> ASGIApp:
    cors = CORSMiddleware(
        app,
        allow_origins=origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
        expose_headers=["*"],
    )
    return _with_security(cors)


def _scope(method: str, headers: list[tuple[bytes, bytes]]) -> Scope:
    return {
        "type": "http",
        "http_version": "2",
        "method": method,
        "path": "/api/notes.v1.NotesService/GetNote",
        "root_path": "",
        "headers": headers,
        "client": ("203.0.113.9", 4000),
    }


async def _run(app: ASGIApp, scope: Scope) -> tuple[int, list[tuple[bytes, bytes]], bytes]:
    messages: list[Message] = []

    async def receive() -> Message:
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message: Message) -> None:
        messages.append(message)

    await app(scope, receive, send)
    start = messages[0]
    body = b"".join(m.get("body", b"") for m in messages[1:])
    return start["status"], sorted(start["headers"]), body


@pytest.mark.parametrize(
    ("origins", "request_headers", "response_headers"),
    list(itertools.product(ORIGIN_POLICIES, REQUEST_HEADERS, RESPONSE_HEADERS)),
)
async def test_simple_responses_match_starlette(
    origins: list[str],
    request_headers: list[tuple[bytes, bytes]],
    response_headers: list[tuple[bytes, bytes]],
) -> None:
    inner = _responder(response_headers)

    expected = await _run(_starlette_stack(inner, origins), _scope("POST", request_headers))
    actual = await _run(EdgeMiddleware(inner, cors_origins=origins), _scope("POST", request_headers))

    assert actual == expected


@pytest.mark.parametrize("origins", ORIGIN_POLICIES)
@pytest.mark.parametrize(
    "origin", [ALLOWED.encode(), b"https://evil.example.com"], ids=["allowed", "refused"]
)
@pytest.mark.parametrize("requested_headers", [None, b"authorization, connect-protocol-version"])
async def test_preflights_match_starlette(
    origins: list[str], origin: bytes, requested_headers: bytes | None
) -> None:
    headers = [(b"origin", origin), (b"access-control-request-method", b"POST")]
    if requested_headers is not None:
        headers.append((b"access-control-request-headers", requested_headers))
    inner = _responder([])

    expected = await _run(_starlette_stack(inner, origins), _scope("OPTIONS", headers))
    actual = await _run(EdgeMiddleware(inner, cors_origins=origins), _scope("OPTIONS", headers))

    assert actual == expected


async def test_an_options_request_without_a_preflight_header_reaches_the_app() -> None:
    reached: list[str] = []

    async def app(scope: Scope, receive: Receive, send: Send) -> None:
        reached.append(scope["method"])
        await _responder([])(scope, receive, send)

    await _run(
        EdgeMiddleware(app, cors_origins=[ALLOWED]),
        _scope("OPTIONS", [(b"origin", ALLOWED.encode())]),
    )

    assert reached == ["OPTIONS"]


async def test_request_context_is_visible_inside_and_reset_after() -> None:
    seen: dict[str, str | None] = {}

    async def app(scope: Scope, receive: Receive, send: Send) -> None:
        seen["ip"] = audit_ip_var.get()
        seen["ua"] = audit_user_agent_var.get()
        seen["http"] = http_version_var.get()
        await _responder([])(scope, receive, send)

    await _run(
        EdgeMiddleware(app, cors_origins=[ALLOWED]),
        _scope("POST", [(b"user-agent", b"uniffy-test")]),
    )

    assert seen == {"ip": "203.0.113.9", "ua": "uniffy-test", "http": "2"}
    assert audit_ip_var.get() is None
    assert audit_user_agent_var.get() is None


async def test_websockets_pass_through_untouched() -> None:
    received: list[Scope] = []

    async def app(scope: Scope, receive: Receive, send: Send) -> None:
        received.append(scope)

    scope: Scope = {"type": "websocket", "path": "/api/realtime/x", "headers": []}
    await EdgeMiddleware(app, cors_origins=[ALLOWED])(scope, AsyncMock(), AsyncMock())

    assert received == [scope]
