"""Only `prepare` creates the bucket."""

from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from unittest.mock import AsyncMock

import pytest
from botocore.exceptions import ClientError

from uniffy.infrastructure.storage.s3 import S3Config, S3Storage


def answer(code: str) -> ClientError:
    return ClientError({"Error": {"Code": code}}, "HeadBucket")


@pytest.fixture
def client() -> AsyncMock:
    return AsyncMock()


@pytest.fixture
def storage(client: AsyncMock, monkeypatch: pytest.MonkeyPatch) -> S3Storage:
    storage = S3Storage(
        S3Config(
            endpoint_url="http://storage.invalid",
            access_key="key",
            secret_key="secret",
            bucket_name="work",
        )
    )

    @asynccontextmanager
    async def get_client() -> AsyncGenerator[AsyncMock]:
        yield client

    monkeypatch.setattr(storage, "_get_client", get_client)
    return storage


@pytest.mark.parametrize("code", ["404", "NoSuchBucket"])
async def test_a_missing_bucket_is_created_by_prepare_alone(
    storage: S3Storage, client: AsyncMock, code: str
) -> None:
    client.head_bucket.side_effect = answer(code)

    with pytest.raises(RuntimeError, match="work does not exist. Run `python -m uniffy migrate`"):
        await storage.startup()
    client.create_bucket.assert_not_awaited()

    await storage.prepare()
    client.create_bucket.assert_awaited_once_with(Bucket="work")


@pytest.mark.parametrize("error", [None, answer("403")], ids=["readable", "limited login"])
async def test_an_existing_bucket_is_left_alone(
    storage: S3Storage, client: AsyncMock, error: ClientError | None
) -> None:
    client.head_bucket.side_effect = error

    await storage.prepare()
    await storage.startup()

    client.create_bucket.assert_not_awaited()


async def test_a_failing_store_is_no_missing_bucket(storage: S3Storage, client: AsyncMock) -> None:
    client.head_bucket.side_effect = answer("503")

    for step in (storage.prepare, storage.startup):
        with pytest.raises(ClientError):
            await step()
    client.create_bucket.assert_not_awaited()
