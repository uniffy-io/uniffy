"""Client reuse contracts for the S3 storage adapter."""

from __future__ import annotations

import asyncio
from typing import Any

import pytest
from botocore.exceptions import ClientError
from loguru import logger

from uniffy.core.storage import ObjectNotFoundError
from uniffy.infrastructure.storage.s3 import S3Config, S3Storage


class _FakeClient:
    def __init__(self) -> None:
        self.closed = False
        self.get_calls = 0

    async def get_object(self, **_kwargs: Any) -> dict[str, Any]:
        self.get_calls += 1
        await asyncio.sleep(0)
        return {"Body": _FakeBody()}

    async def complete_multipart_upload(self, **_kwargs: Any) -> dict[str, Any]:
        return {"ETag": "etag"}

    async def abort_multipart_upload(self, **_kwargs: Any) -> dict[str, Any]:
        return {}


class _FakeBody:
    async def __aenter__(self) -> _FakeBody:
        return self

    async def __aexit__(self, *_exc: object) -> None:
        return None

    async def read(self) -> bytes:
        return b"jpeg"


class _ClientFactory:
    def __init__(self) -> None:
        self.clients: list[_FakeClient] = []

    def __call__(self, *_args: Any, **_kwargs: Any) -> _ClientContext:
        return _ClientContext(self)


class _ClientContext:
    def __init__(self, factory: _ClientFactory) -> None:
        self.factory = factory
        self.client: _FakeClient | None = None

    async def __aenter__(self) -> _FakeClient:
        await asyncio.sleep(0)
        self.client = _FakeClient()
        self.factory.clients.append(self.client)
        return self.client

    async def __aexit__(self, *_exc: object) -> None:
        if self.client is not None:
            self.client.closed = True


def _storage(monkeypatch: pytest.MonkeyPatch) -> tuple[S3Storage, _ClientFactory]:
    storage = S3Storage(
        S3Config(
            endpoint_url="http://storage.invalid",
            access_key="key",
            secret_key="secret",
            bucket_name="bucket",
        )
    )
    factory = _ClientFactory()
    monkeypatch.setattr(storage._session, "client", factory)
    return storage, factory


async def test_concurrent_reads_share_one_client(monkeypatch: pytest.MonkeyPatch) -> None:
    storage, factory = _storage(monkeypatch)

    bodies = await asyncio.gather(*(storage.download_bytes(f"k{i}") for i in range(40)))

    assert bodies == [b"jpeg"] * 40
    assert len(factory.clients) == 1
    assert factory.clients[0].get_calls == 40


async def test_shutdown_closes_the_shared_client_and_a_later_call_opens_a_new_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    storage, factory = _storage(monkeypatch)
    await storage.download_bytes("k")

    await storage.shutdown()
    await storage.download_bytes("k")

    assert [client.closed for client in factory.clients] == [True, False]


async def test_streams_open_their_own_client(monkeypatch: pytest.MonkeyPatch) -> None:
    storage, factory = _storage(monkeypatch)
    await storage.download_bytes("k")

    async with storage._stream_client() as streaming:
        shared = await storage._shared_client()
        assert streaming is not shared

    assert [client.closed for client in factory.clients] == [False, True]


def test_a_new_event_loop_opens_its_own_client(monkeypatch: pytest.MonkeyPatch) -> None:
    storage, factory = _storage(monkeypatch)

    asyncio.run(storage.download_bytes("k"))
    asyncio.run(storage.download_bytes("k"))

    assert len(factory.clients) == 2


@pytest.mark.parametrize(("code", "missing"), [("NoSuchKey", True), ("404", True), ("AccessDenied", False)])
async def test_a_missing_key_reads_as_object_not_found(
    monkeypatch: pytest.MonkeyPatch, code: str, missing: bool
) -> None:
    storage, _ = _storage(monkeypatch)

    async def refuse(**_kwargs: Any) -> dict[str, Any]:
        raise ClientError({"Error": {"Code": code}}, "GetObject")

    monkeypatch.setattr(_FakeClient, "get_object", lambda _self, **kwargs: refuse(**kwargs))

    expected = ObjectNotFoundError if missing else ClientError
    with pytest.raises(expected):
        await storage.download_bytes("thumbs/gone.jpg")


async def test_finishing_an_upload_logs_its_id_and_never_the_file_name(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    storage, _factory = _storage(monkeypatch)
    lines: list[str] = []
    sink = logger.add(lambda message: lines.append(str(message)), level="INFO", serialize=True)
    try:
        for finish in (
            storage.complete_multipart_upload("org/files/Dismissal J Doe.pdf", "upload-1", []),
            storage.abort_multipart_upload("org/files/Dismissal J Doe.pdf", "upload-2"),
        ):
            await finish
    finally:
        logger.remove(sink)

    logged = "".join(lines)
    assert "upload-1" in logged
    assert "upload-2" in logged
    assert "Dismissal" not in logged
