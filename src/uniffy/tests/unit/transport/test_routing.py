"""Front door and dispatcher routing: the same scopes a Starlette Mount produced."""

from __future__ import annotations

from unittest.mock import AsyncMock

from starlette.types import Message, Scope

from uniffy.transport.routing import ApiFrontDoor, ConnectRPCDispatcher


async def _noop_receive() -> Message:
    return {"type": "http.request", "body": b"", "more_body": False}


def _scope(path: str, kind: str = "http", root_path: str = "") -> Scope:
    return {"type": kind, "path": path, "root_path": root_path, "headers": []}


async def test_api_requests_reach_the_dispatcher_with_a_mount_scope() -> None:
    api, app = AsyncMock(), AsyncMock()
    door = ApiFrontDoor(api, app)

    await door(_scope("/api/notes.v1.NotesService/GetNote"), _noop_receive, AsyncMock())
    await door(_scope("/api/realtime/doc", kind="websocket"), _noop_receive, AsyncMock())

    app.assert_not_called()
    scopes = [call.args[0] for call in api.call_args_list]
    assert [(s["path"], s["root_path"]) for s in scopes] == [
        ("/api/notes.v1.NotesService/GetNote", "/api"),
        ("/api/realtime/doc", "/api"),
    ]


async def test_everything_else_and_the_lifespan_reach_the_app() -> None:
    api, app = AsyncMock(), AsyncMock()
    door = ApiFrontDoor(api, app)

    for scope in (
        _scope("/healthz"),
        _scope("/api"),
        _scope("/apiary/x"),
        _scope("/internal/webhooks/livekit"),
        {"type": "lifespan"},
    ):
        await door(scope, _noop_receive, AsyncMock())

    api.assert_not_called()
    assert app.call_count == 5


async def test_the_server_root_path_is_respected() -> None:
    api, app = AsyncMock(), AsyncMock()
    door = ApiFrontDoor(api, app)

    await door(_scope("/uniffy/api/x/y", root_path="/uniffy"), _noop_receive, AsyncMock())

    assert api.call_args.args[0]["root_path"] == "/uniffy/api"


async def test_dispatcher_strips_the_mount_and_matches_whole_segments() -> None:
    notes, avatars, files = AsyncMock(), AsyncMock(), AsyncMock()
    dispatcher = ConnectRPCDispatcher()
    dispatcher.add_service("/notes.v1.NotesService", notes)
    dispatcher.add_service("/agents/avatars", avatars)
    dispatcher.add_service("/files", files)

    await dispatcher(
        _scope("/api/notes.v1.NotesService/GetNote", root_path="/api"), _noop_receive, AsyncMock()
    )
    await dispatcher(_scope("/api/agents/avatars/a/b", root_path="/api"), _noop_receive, AsyncMock())
    await dispatcher(_scope("/api/files", root_path="/api"), _noop_receive, AsyncMock())

    assert notes.call_args.args[0]["path"] == "/notes.v1.NotesService/GetNote"
    assert avatars.call_args.args[0]["path"] == "/agents/avatars/a/b"
    assert files.call_args.args[0]["path"] == "/files"


async def test_dispatcher_answers_404_for_partial_or_unknown_prefixes() -> None:
    avatars = AsyncMock()
    dispatcher = ConnectRPCDispatcher()
    dispatcher.add_service("/agents/avatars", avatars)
    messages: list[Message] = []

    async def send(message: Message) -> None:
        messages.append(message)

    for path in ("/agents", "/agents/avatarsx/1", "/", "/unknown.v1.Service/Call"):
        await dispatcher(_scope(path), _noop_receive, send)

    avatars.assert_not_called()
    assert [m["status"] for m in messages if m["type"] == "http.response.start"] == [404] * 4


async def test_dispatcher_hands_unmatched_paths_to_the_fallback() -> None:
    fallback = AsyncMock()
    dispatcher = ConnectRPCDispatcher()
    dispatcher.add_service("/files", AsyncMock())
    dispatcher.set_fallback(fallback)

    await dispatcher(_scope("/api/other/path", root_path="/api"), _noop_receive, AsyncMock())

    assert fallback.call_args.args[0]["path"] == "/other/path"
