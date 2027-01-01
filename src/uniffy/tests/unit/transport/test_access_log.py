"""HTTP access log: one record per request, the authenticated user without a second decode."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Annotated, Any
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID, uuid4

import pytest
from fastapi import Depends, FastAPI
from fastapi.responses import Response, StreamingResponse
from fastapi.testclient import TestClient
from loguru import logger

from uniffy.core.auth import http as auth_http
from uniffy.core.auth.http import get_current_user_id
from uniffy.core.auth.tokens import create_access_token
from uniffy.transport import http as transport_http
from uniffy.transport.http import setup_request_logging


@pytest.fixture
def records() -> Iterator[list[dict[str, Any]]]:
    captured: list[dict[str, Any]] = []
    sink = logger.add(
        lambda message: captured.append(message.record),
        level="INFO",
        filter=lambda record: record["extra"].get("component") == "transport.http",
    )
    yield captured
    logger.remove(sink)


@pytest.fixture
def client(monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setenv("UNIFFY_JWT_SECRET_KEY", "x" * 64)
    monkeypatch.setattr(auth_http, "recent_token_revocation", AsyncMock(return_value=None))
    app = FastAPI()
    setup_request_logging(app)

    @app.get("/thumbnails/{file_id}")
    async def thumbnail(
        file_id: str, user_id: Annotated[UUID, Depends(get_current_user_id)]
    ) -> Response:
        return Response(b"png")

    @app.get("/stream")
    async def stream() -> StreamingResponse:
        async def chunks():
            yield b"a"
            yield b"b"

        return StreamingResponse(chunks())

    @app.get("/boom")
    async def boom() -> Response:
        raise RuntimeError("kaput")

    return TestClient(app, raise_server_exceptions=False)


def _fields(record: dict[str, Any]) -> dict[str, Any]:
    extra = record["extra"]
    return {
        "level": record["level"].name,
        "message": record["message"],
        "user_id": extra["user_id"],
        "status_code": extra.get("status_code"),
    }


def test_authenticated_request_logs_the_dependency_user_without_decoding_again(
    client: TestClient, records: list[dict[str, Any]], monkeypatch: pytest.MonkeyPatch
) -> None:
    user_id = uuid4()
    token = create_access_token(user_id, token_version=1)
    decode = MagicMock(side_effect=AssertionError("decoded twice"))
    monkeypatch.setattr(transport_http, "decode_access_token", decode)

    response = client.get("/thumbnails/f", headers={"authorization": f"Bearer {token}"})

    assert response.status_code == 200
    assert [_fields(r) for r in records] == [
        {
            "level": "INFO",
            "message": "access /thumbnails/f",
            "user_id": str(user_id),
            "status_code": 200,
        }
    ]


def test_denied_request_still_names_the_token_subject(
    client: TestClient, records: list[dict[str, Any]], monkeypatch: pytest.MonkeyPatch
) -> None:
    user_id = uuid4()
    token = create_access_token(user_id, token_version=1)
    monkeypatch.setattr(auth_http, "recent_token_revocation", AsyncMock(return_value="revoked"))

    response = client.get("/thumbnails/f", headers={"authorization": f"Bearer {token}"})

    assert response.status_code == 401
    assert [_fields(r) for r in records] == [
        {
            "level": "WARNING",
            "message": "access denied /thumbnails/f",
            "user_id": str(user_id),
            "status_code": 401,
        }
    ]


def test_anonymous_and_streamed_responses_log_once(
    client: TestClient, records: list[dict[str, Any]]
) -> None:
    assert client.get("/thumbnails/f").status_code == 401
    assert client.get("/stream").content == b"ab"

    assert [(r["message"], r["extra"]["user_id"]) for r in records] == [
        ("access denied /thumbnails/f", "unauthenticated"),
        ("access /stream", "unauthenticated"),
    ]


def test_unhandled_error_logs_an_error(client: TestClient, records: list[dict[str, Any]]) -> None:
    assert client.get("/boom").status_code == 500

    assert [(r["level"].name, r["message"], r["extra"]["error_type"]) for r in records] == [
        ("ERROR", "error /boom", "RuntimeError")
    ]


def test_paths_with_braces_are_logged_verbatim(
    client: TestClient, records: list[dict[str, Any]]
) -> None:
    assert client.get("/missing/%7Bid%7D").status_code == 404
    assert client.get("/thumbnails/%7Bid%7D").status_code == 401

    assert [(r["level"].name, r["message"]) for r in records] == [
        ("INFO", "access /missing/{id}"),
        ("WARNING", "access denied /thumbnails/{id}"),
    ]
