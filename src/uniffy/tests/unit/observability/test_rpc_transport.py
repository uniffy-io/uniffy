import asyncio
import gzip
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from unittest.mock import AsyncMock, MagicMock

import pytest
from connectrpc.code import Code
from connectrpc.request import RequestContext
from connectrpc.server import DEFAULT_READ_MAX_BYTES
from fastapi.testclient import TestClient
from protobuf import Message
from uniffy_proto.agents.v1.agents_pb import UploadAgentAvatarRequest, UploadAgentAvatarResponse
from uniffy_proto.auth.v1.auth_pb import LoginRequest, LoginResponse
from uniffy_proto.cal.v1.calendar_pb import (
    ApplyCalendarImportRequest,
    ApplyCalendarImportResponse,
    PreviewCalendarImportRequest,
    PreviewCalendarImportResponse,
)
from uniffy_proto.files.v1.files_pb import UploadChunkRequest, UploadChunkResponse
from uniffy_proto.notifications.v1.notifications_pb import (
    StreamNotificationsRequest,
    StreamNotificationsResponse,
)
from uniffy_proto.presence.v1.presence_pb import (
    GetBulkPresenceRequest,
    GetBulkPresenceResponse,
    PresenceStatus,
)
from uniffy_proto.users.v1.users_pb import UploadAvatarRequest, UploadAvatarResponse

from uniffy.core.auth.principal import current_principal
from uniffy.core.auth.tokens import create_access_token
from uniffy.core.avatars import MAX_AVATAR_BYTES
from uniffy.core.json_codec import loads
from uniffy.core.realtime.buffer import UpdateBuffer
from uniffy.core.realtime.ydoc_manager import YDocManager
from uniffy.core.search import SearchIndexer, WorkspaceSearch
from uniffy.core.search.engine import SearchEngine
from uniffy.core.storage import ObjectStorage
from uniffy.core.types import generate_id
from uniffy.domains.agents.agents.service import AgentsServiceImpl
from uniffy.domains.auth.handlers import AuthHandlers
from uniffy.domains.files.service import FilesServiceImpl
from uniffy.domains.files.uploads import SMALL_CHUNK_SIZE, XLARGE_CHUNK_SIZE
from uniffy.domains.notifications.handlers import NotificationsHandlers
from uniffy.domains.presence.operations import PresenceOperations
from uniffy.domains.scheduling.calendar.ical.parse import MAX_IMPORT_BYTES
from uniffy.domains.scheduling.calendar.service import CalendarServiceImpl
from uniffy.domains.users.service import UsersServiceImpl
from uniffy.factory import FILES_RPC_READ_MAX_BYTES, _create_api_dispatcher
from uniffy.transport.rpc import strict_request_codecs


def _rpc_client(monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setenv("UNIFFY_JWT_SECRET_KEY", "rpc-transport-test-secret-at-least-32-bytes")
    not_revoked = AsyncMock(return_value=None)
    monkeypatch.setattr("uniffy.domains.auth.interceptors.recent_token_revocation", not_revoked)
    monkeypatch.setattr("uniffy.domains.auth.interceptors.token_revocation", not_revoked)
    search = WorkspaceSearch(MagicMock(spec=SearchEngine))
    buffer = UpdateBuffer()
    dispatcher = _create_api_dispatcher(
        MagicMock(spec=ObjectStorage),
        search,
        SearchIndexer(search),
        buffer,
        YDocManager(buffer=buffer),
    )
    return TestClient(
        dispatcher,
        headers={
            "authorization": f"Bearer {create_access_token(generate_id())}",
            "connect-protocol-version": "1",
        },
    )


def test_private_rpc_authenticates_before_decoding(monkeypatch: pytest.MonkeyPatch) -> None:
    body = b"{private-parser-detail"
    response = _rpc_client(monkeypatch).post(
        "/files.v1.FilesService/UploadChunk",
        content=body,
        headers={"authorization": "", "content-type": "application/json"},
    )

    assert response.status_code == 401
    assert response.json()["code"] == Code.UNAUTHENTICATED.name.lower()
    assert body.decode() not in response.text


def test_rpc_deadline_cancels_handler_and_preserves_error_code(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cancelled = False

    async def login(self: AuthHandlers, request: LoginRequest, ctx: RequestContext) -> LoginResponse:
        nonlocal cancelled
        try:
            await asyncio.sleep(1)
        except asyncio.CancelledError:
            cancelled = True
            raise
        return LoginResponse()

    monkeypatch.setattr(AuthHandlers, "login", login)
    response = _rpc_client(monkeypatch).post(
        "/auth.v1.AuthService/Login",
        json={"email": "test@example.com", "password": "test"},
        headers={"connect-timeout-ms": "20"},
    )

    assert response.status_code == 504
    assert response.json()["code"] == Code.DEADLINE_EXCEEDED.name.lower()
    assert cancelled


def test_rpc_rejects_malformed_deadline_before_handler(monkeypatch: pytest.MonkeyPatch) -> None:
    login = AsyncMock(return_value=LoginResponse())
    monkeypatch.setattr(AuthHandlers, "login", login)
    response = _rpc_client(monkeypatch).post(
        "/auth.v1.AuthService/Login",
        json={"email": "test@example.com", "password": "test"},
        headers={"connect-timeout-ms": "invalid"},
    )

    assert response.status_code == 400
    assert response.json()["code"] == Code.INVALID_ARGUMENT.name.lower()
    login.assert_not_called()


def test_stream_deadline_preserves_sent_message_and_closes_handler(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    closed = False
    heartbeat = StreamNotificationsResponse(
        event_type=StreamNotificationsResponse.EventType.HEARTBEAT,
    )

    async def stream(
        self: NotificationsHandlers, request: StreamNotificationsRequest, ctx: RequestContext
    ) -> AsyncIterator[StreamNotificationsResponse]:
        nonlocal closed
        try:
            yield heartbeat
            await asyncio.sleep(1)
        finally:
            closed = True

    monkeypatch.setattr(NotificationsHandlers, "stream_notifications", stream)
    request = StreamNotificationsRequest(organization_id=str(generate_id())).to_binary()
    response = _rpc_client(monkeypatch).post(
        "/notifications.v1.NotificationsService/StreamNotifications",
        content=b"\x00" + len(request).to_bytes(4, "big") + request,
        headers={"content-type": "application/connect+proto", "connect-timeout-ms": "20"},
    )

    assert response.status_code == 200
    expected = heartbeat.to_binary()
    first_frame = b"\x00" + len(expected).to_bytes(4, "big") + expected
    assert response.content.startswith(first_frame)
    trailer = response.content[len(first_frame) :]
    assert trailer[0] == 2
    assert int.from_bytes(trailer[1:5], "big") == len(trailer[5:])
    assert loads(trailer[5:])["error"]["code"] == Code.DEADLINE_EXCEEDED.name.lower()
    assert closed


@pytest.mark.parametrize("codec_name", ["proto", "json"])
@pytest.mark.parametrize("populated", [False, True])
def test_bulk_presence_preserves_status_and_optional_timestamps(
    monkeypatch: pytest.MonkeyPatch, codec_name: str, populated: bool
) -> None:
    organization_id = generate_id()
    online_id, away_id, offline_id, missing_id = [generate_id() for _ in range(4)]
    results = {
        str(online_id): {
            "status": "online",
            "last_active": "2026-09-24T12:34:56.123456+02:00",
            "custom_status": {
                "text": "Focused",
                "expires_at": "2026-09-24T15:00:00+02:00",
            },
        },
        str(away_id): {"status": "away", "custom_status": {"text": "Back soon"}},
        str(offline_id): {},
    }
    get_presence = AsyncMock(return_value=results if populated else {})
    monkeypatch.setattr(PresenceOperations, "get_bulk_presence", get_presence)
    monkeypatch.setattr(
        "uniffy.domains.presence.handlers.open_session",
        MagicMock(return_value=AsyncMock()),
    )
    codec = next(codec for codec in strict_request_codecs() if codec.name() == codec_name)
    user_ids = [online_id, away_id, offline_id, missing_id]
    request = GetBulkPresenceRequest(
        organization_id=str(organization_id), user_ids=[str(uid) for uid in user_ids]
    )
    response = _rpc_client(monkeypatch).post(
        "/presence.v1.PresenceService/GetBulkPresence",
        content=codec.encode(request),
        headers={"content-type": f"application/{codec_name}"},
    )

    assert response.status_code == 200
    get_presence.assert_awaited_once_with(organization_id, user_ids)
    decoded = codec.decode(response.content, GetBulkPresenceResponse)
    assert set(decoded.presences) == (set(results) if populated else set())
    if not populated:
        return

    online = decoded.presences[str(online_id)]
    assert online.status == PresenceStatus.ONLINE
    assert online.status_text == "Focused"
    assert online.status_emoji == ""
    assert online.last_active.to_datetime() == datetime(2026, 9, 24, 10, 34, 56, 123456, tzinfo=UTC)
    assert online.status_expires_at.to_datetime() == datetime(2026, 9, 24, 13, tzinfo=UTC)
    away = decoded.presences[str(away_id)]
    assert away.status == PresenceStatus.AWAY
    assert away.status_text == "Back soon"
    assert not away.has_field("last_active")
    assert not away.has_field("status_expires_at")
    offline = decoded.presences[str(offline_id)]
    assert offline.status == PresenceStatus.OFFLINE
    assert offline.status_text == ""
    assert not offline.has_field("last_active")
    assert not offline.has_field("status_expires_at")


@pytest.mark.parametrize("body", [b"{private-parser-detail", b'{"unknown_field": 1}'])
@pytest.mark.parametrize("content_type", ["application/json", "application/json; charset=utf-8"])
def test_public_rpc_rejects_invalid_json_without_parser_details(
    monkeypatch: pytest.MonkeyPatch, body: bytes, content_type: str
) -> None:
    response = _rpc_client(monkeypatch).post(
        "/auth.v1.AuthService/Login",
        content=body,
        headers={"authorization": "", "content-type": content_type},
    )

    assert response.status_code == 400
    assert response.json() == {"code": "invalid_argument", "message": "Malformed request body"}


@pytest.mark.parametrize("compressed", [False, True])
def test_regular_rpc_rejects_oversized_messages(
    monkeypatch: pytest.MonkeyPatch, compressed: bool
) -> None:
    request = LoginRequest(password="x" * (DEFAULT_READ_MAX_BYTES + 1))
    codec = strict_request_codecs()[0]
    body = codec.encode(request)
    headers = {"content-type": "application/proto"}
    if compressed:
        body = gzip.compress(body)
        headers["content-encoding"] = "gzip"

    response = _rpc_client(monkeypatch).post(
        "/auth.v1.AuthService/Login", content=body, headers=headers
    )

    assert response.status_code == 429
    assert response.json()["code"] == Code.RESOURCE_EXHAUSTED.name.lower()


@pytest.mark.parametrize(
    ("codec_name", "chunk_size"), [("proto", SMALL_CHUNK_SIZE), ("json", XLARGE_CHUNK_SIZE)]
)
def test_upload_chunk_preserves_supported_payload_sizes(
    monkeypatch: pytest.MonkeyPatch, codec_name: str, chunk_size: int
) -> None:
    received: list[int] = []
    accepted_header = "true"

    async def receive_chunk(
        self: FilesServiceImpl, request: UploadChunkRequest, ctx: RequestContext
    ) -> UploadChunkResponse:
        assert current_principal().user_id
        received.append(len(request.data))
        ctx.response_headers.add("x-upload-accepted", accepted_header)
        return UploadChunkResponse(chunk_number=request.chunk_number)

    monkeypatch.setattr(FilesServiceImpl, "upload_chunk", receive_chunk)
    client = _rpc_client(monkeypatch)
    codec = next(codec for codec in strict_request_codecs() if codec.name() == codec_name)
    request = UploadChunkRequest(
        upload_id=str(generate_id()), chunk_number=1, data=b"x" * chunk_size
    )
    response = client.post(
        "/files.v1.FilesService/UploadChunk",
        content=codec.encode(request),
        headers={"content-type": f"application/{codec_name}"},
    )

    assert response.status_code == 200
    assert received == [chunk_size]
    assert response.headers["x-upload-accepted"] == accepted_header
    assert codec.decode(response.content, UploadChunkResponse).chunk_number == 1


def test_upload_rpc_still_rejects_oversized_messages(monkeypatch: pytest.MonkeyPatch) -> None:
    response = _rpc_client(monkeypatch).post(
        "/files.v1.FilesService/UploadChunk",
        content=b"x" * (FILES_RPC_READ_MAX_BYTES + 1),
        headers={"content-type": "application/proto"},
    )

    assert response.status_code == 429
    assert response.json()["code"] == Code.RESOURCE_EXHAUSTED.name.lower()


@pytest.mark.parametrize("codec_name", ["proto", "json"])
@pytest.mark.parametrize(
    ("service_type", "handler_name", "path", "request_type", "response_type", "field", "size"),
    [
        (
            UsersServiceImpl,
            "upload_avatar",
            "/users.v1.UsersService/UploadAvatar",
            UploadAvatarRequest,
            UploadAvatarResponse,
            "image_data",
            MAX_AVATAR_BYTES,
        ),
        (
            AgentsServiceImpl,
            "upload_agent_avatar",
            "/agents.v1.AgentsService/UploadAgentAvatar",
            UploadAgentAvatarRequest,
            UploadAgentAvatarResponse,
            "image_data",
            MAX_AVATAR_BYTES,
        ),
        (
            CalendarServiceImpl,
            "preview_calendar_import",
            "/cal.v1.CalendarService/PreviewCalendarImport",
            PreviewCalendarImportRequest,
            PreviewCalendarImportResponse,
            "content",
            MAX_IMPORT_BYTES,
        ),
        (
            CalendarServiceImpl,
            "apply_calendar_import",
            "/cal.v1.CalendarService/ApplyCalendarImport",
            ApplyCalendarImportRequest,
            ApplyCalendarImportResponse,
            "content",
            MAX_IMPORT_BYTES,
        ),
    ],
)
def test_avatar_and_calendar_rpcs_admit_supported_payloads(
    monkeypatch: pytest.MonkeyPatch,
    codec_name: str,
    service_type: type,
    handler_name: str,
    path: str,
    request_type: type[Message],
    response_type: type[Message],
    field: str,
    size: int,
) -> None:
    received: list[int] = []

    async def receive_payload(self: object, request: Message, ctx: RequestContext) -> Message:
        assert current_principal().user_id
        received.append(len(getattr(request, field)))
        return response_type()

    monkeypatch.setattr(service_type, handler_name, receive_payload)
    codec = next(codec for codec in strict_request_codecs() if codec.name() == codec_name)
    request = request_type(**{field: b"x" * size})
    response = _rpc_client(monkeypatch).post(
        path,
        content=codec.encode(request),
        headers={"content-type": f"application/{codec_name}"},
    )

    assert response.status_code == 200
    assert received == [size]
