"""Per-request cost of the HTTP stack in front of handlers, measured in process.

Each round sends 1000 requests, so milliseconds per round read as microseconds per
request. The RPC handler is replaced by a constant reply, which leaves the edge
middleware, front door, dispatcher, Connect runtime and interceptors on the clock.
The authenticated variant signs a real access token and stubs only the revocation
read, so token verification and principal setup count but no database round trip.
"""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from unittest.mock import MagicMock
from uuid import uuid4

import pytest
from starlette.types import ASGIApp, Message, Scope
from uniffy_proto.notifications.v1.notifications_pb import GetVapidPublicKeyResponse
from uniffy_proto.settings.v1.settings_pb import GetProfileResponse

from uniffy.core.auth.tokens import create_access_token
from uniffy.core.search.engine import SearchEngine
from uniffy.core.storage import ObjectStorage
from uniffy.domains.auth import interceptors
from uniffy.factory import create_app
from uniffy.transport.edge import EdgeMiddleware
from uniffy.transport.routing import ApiFrontDoor, ConnectRPCDispatcher

BATCH = 1000
ORIGIN = b"https://app.example.com"
RPC_PATH = "/api/notifications.v1.NotificationsService/GetVapidPublicKey"
AUTHENTICATED_RPC_PATH = "/api/settings.v1.SettingsService/GetProfile"
HEADERS = [
    (b"host", b"app.example.com"),
    (b"content-type", b"application/proto"),
    (b"connect-protocol-version", b"1"),
    (b"origin", ORIGIN),
    (b"user-agent", b"Mozilla/5.0 benchmark"),
    (b"content-length", b"0"),
]


def _scope(path: str, method: str = "POST") -> Scope:
    return {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.4"},
        "http_version": "1.1",
        "method": method,
        "scheme": "https",
        "path": path,
        "raw_path": path.encode(),
        "root_path": "",
        "query_string": b"",
        "headers": HEADERS if method == "POST" else HEADERS[:1] + HEADERS[3:5],
        "client": ("203.0.113.9", 50000),
        "server": ("10.0.0.2", 8000),
        "extensions": {"http.response.trailers": {}},
    }


async def _call(app: ASGIApp, scope: Scope) -> int:
    delivered = False
    status = 0

    async def receive() -> Message:
        nonlocal delivered
        if not delivered:
            delivered = True
            return {"type": "http.request", "body": b"", "more_body": False}
        # Like a server: nothing more arrives until the client goes away.
        await asyncio.get_running_loop().create_future()
        raise AssertionError("unreachable")

    async def send(message: Message) -> None:
        nonlocal status
        if message["type"] == "http.response.start":
            status = message["status"]

    await app(dict(scope), receive, send)
    return status


@pytest.fixture(scope="module")
def loop() -> Iterator[asyncio.AbstractEventLoop]:
    event_loop = asyncio.new_event_loop()
    yield event_loop
    event_loop.close()


@pytest.fixture(scope="module")
def app() -> EdgeMiddleware:
    with pytest.MonkeyPatch.context() as patch:
        patch.setenv("UNIFFY_CORS_ORIGINS", ORIGIN.decode())
        patch.setenv("UNIFFY_LOG_FORMAT", "json")
        edge = create_app(
            storage=MagicMock(spec=ObjectStorage),
            search_engine=MagicMock(spec=SearchEngine),
        )
    assert isinstance(edge, EdgeMiddleware)
    door = edge.app
    assert isinstance(door, ApiFrontDoor)
    dispatcher = door.api
    assert isinstance(dispatcher, ConnectRPCDispatcher)
    service = dict(dispatcher.services)["/notifications.v1.NotificationsService"]

    async def constant_reply(request: object, ctx: object) -> GetVapidPublicKeyResponse:
        return GetVapidPublicKeyResponse(public_key="k")

    service.app._service.get_vapid_public_key = constant_reply
    return edge


@pytest.fixture(scope="module")
def bearer(app: EdgeMiddleware) -> Iterator[bytes]:
    async def not_revoked(*_args: object) -> None:
        return None

    async def constant_profile(request: object, ctx: object) -> GetProfileResponse:
        return GetProfileResponse()

    service = dict(app.app.api.services)["/settings.v1.SettingsService"]
    with pytest.MonkeyPatch.context() as patch:
        patch.setenv("UNIFFY_JWT_SECRET_KEY", "request-stack-benchmark-" + "k" * 40)
        patch.setattr(interceptors, "recent_token_revocation", not_revoked)
        patch.setattr(service._service, "get_profile", constant_profile)
        token = create_access_token(
            uuid4(),
            organization_id=uuid4(),
            token_version=1,
            session_id=uuid4(),
            full_name="Benchmark User",
        )
        yield f"Bearer {token}".encode()


def _run(benchmark, loop: asyncio.AbstractEventLoop, app: ASGIApp, scope: Scope, status: int):
    assert loop.run_until_complete(_call(app, scope)) == status

    async def batch() -> None:
        for _ in range(BATCH):
            await _call(app, scope)

    benchmark.pedantic(lambda: loop.run_until_complete(batch()), rounds=5, warmup_rounds=1)


def test_unary_rpc_through_the_full_stack(benchmark, loop, app) -> None:
    _run(benchmark, loop, app, _scope(RPC_PATH), 200)


def test_authenticated_unary_rpc_through_the_full_stack(benchmark, loop, app, bearer) -> None:
    scope = _scope(AUTHENTICATED_RPC_PATH)
    scope["headers"] = [*scope["headers"], (b"authorization", bearer)]
    _run(benchmark, loop, app, scope, 200)


def test_unary_rpc_from_the_dispatcher(benchmark, loop, app) -> None:
    scope = _scope(RPC_PATH)
    scope["root_path"] = "/api"
    _run(benchmark, loop, app.app.api, scope, 200)


def test_asset_route_refusal_through_the_full_stack(benchmark, loop, app) -> None:
    _run(benchmark, loop, app, _scope(f"/api/thumbnails/{uuid4()}/{uuid4()}", "GET"), 401)


def test_edge_middleware_alone(benchmark, loop) -> None:
    async def reply(scope: Scope, receive, send) -> None:
        await receive()
        await send({"type": "http.response.start", "status": 204, "headers": []})
        await send({"type": "http.response.body", "body": b""})

    edge = EdgeMiddleware(reply, cors_origins=[ORIGIN.decode()])
    _run(benchmark, loop, edge, _scope(RPC_PATH), 204)
