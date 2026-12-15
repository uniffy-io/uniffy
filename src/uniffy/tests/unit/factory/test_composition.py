from unittest.mock import AsyncMock, MagicMock

import pytest
from starlette.types import ASGIApp, Message, Scope

from uniffy.core.realtime.buffer import UpdateBuffer
from uniffy.core.realtime.ydoc_manager import YDocManager
from uniffy.core.search import SearchIndexer, WorkspaceSearch
from uniffy.core.search.engine import SearchEngine
from uniffy.core.storage import ObjectStorage
from uniffy.core.streaming.disconnect import StreamDisconnectMiddleware
from uniffy.core.streaming.middleware import (
    StreamingMethodsMiddleware,
    StreamRevokeWatchMiddleware,
)
from uniffy.domains.platform.config.service import SystemConfigServiceImpl
from uniffy.factory import _create_api_dispatcher
from uniffy.transport.routing import ConnectRPCDispatcher


def _dispatcher() -> ConnectRPCDispatcher:
    search = WorkspaceSearch(MagicMock(spec=SearchEngine))
    buffer = UpdateBuffer()
    return _create_api_dispatcher(
        MagicMock(spec=ObjectStorage),
        search,
        SearchIndexer(search),
        buffer,
        YDocManager(buffer=buffer),
    )


def _unwrap_streaming(app: ASGIApp) -> ASGIApp:
    while isinstance(
        app, (StreamingMethodsMiddleware, StreamDisconnectMiddleware, StreamRevokeWatchMiddleware)
    ):
        app = app.app
    return app


def test_constructed_bindings_are_unique_and_match_generated_endpoints() -> None:
    dispatcher = _dispatcher()
    prefixes = [prefix for prefix, _ in dispatcher.services]

    assert len(prefixes) == len(set(prefixes))
    for prefix, application in dispatcher.services:
        application = _unwrap_streaming(application)
        if getattr(application, "_desc", None) is None and not hasattr(application, "_endpoints"):
            continue
        assert application.path == prefix
        endpoints = application._resolve_endpoints(application._service)
        assert endpoints
        assert all(path.startswith(f"{prefix}/") for path in endpoints)


def test_streaming_and_platform_bindings_keep_their_required_shape() -> None:
    services = dict(_dispatcher().services)

    runtime = services["/agents.v1.RuntimeService"]
    assert isinstance(runtime, StreamingMethodsMiddleware)
    assert isinstance(runtime.streaming_app, StreamDisconnectMiddleware)
    assert isinstance(runtime.streaming_app.app, StreamRevokeWatchMiddleware)
    assert runtime.streaming_app.app.app is runtime.app
    assert runtime.streaming_paths == {
        "/agents.v1.RuntimeService/StreamSendMessage",
        "/agents.v1.RuntimeService/RerunFromMessage",
        "/agents.v1.RuntimeService/SubscribeToRun",
    }

    system_config = _unwrap_streaming(services["/superadmin.v1.SystemConfigService"])
    assert isinstance(system_config._service, SystemConfigServiceImpl)


def test_duplicate_prefix_is_rejected_at_composition_time() -> None:
    dispatcher = ConnectRPCDispatcher()
    application = AsyncMock()
    dispatcher.add_service("/notes.v1.NotesService", application)

    with pytest.raises(ValueError, match="Duplicate service prefix"):
        dispatcher.add_service("/notes.v1.NotesService", application)


async def test_dispatcher_matches_a_complete_path_segment() -> None:
    dispatcher = ConnectRPCDispatcher()
    application = AsyncMock()
    dispatcher.add_service("/files", application)
    messages: list[Message] = []

    async def receive() -> Message:
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message: Message) -> None:
        messages.append(message)

    scope: Scope = {
        "type": "http",
        "path": "/files.v1.FilesService/ListFiles",
        "root_path": "",
    }
    await dispatcher(scope, receive, send)

    application.assert_not_called()
    assert messages[0]["status"] == 404


async def test_only_streaming_methods_take_the_stream_plumbing() -> None:
    services = dict(_dispatcher().services)
    notifications = services["/notifications.v1.NotificationsService"]
    assert isinstance(notifications, StreamingMethodsMiddleware)
    inner, streaming = AsyncMock(), AsyncMock()
    notifications.app, notifications.streaming_app = inner, streaming

    async def receive() -> Message:
        return {"type": "http.request", "body": b"", "more_body": False}

    for method in ("GetVapidPublicKey", "StreamNotifications"):
        scope: Scope = {
            "type": "http",
            "path": f"/notifications.v1.NotificationsService/{method}",
            "headers": [],
        }
        await notifications(scope, receive, AsyncMock())

    assert inner.call_args.args[0]["path"].endswith("/GetVapidPublicKey")
    assert streaming.call_args.args[0]["path"].endswith("/StreamNotifications")
