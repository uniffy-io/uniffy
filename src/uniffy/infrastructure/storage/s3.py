"""Async S3-compatible object-storage adapter."""

import asyncio
import time
from collections.abc import AsyncGenerator, AsyncIterator
from contextlib import AbstractAsyncContextManager, AsyncExitStack, asynccontextmanager
from dataclasses import dataclass
from typing import Any

import aioboto3
from botocore.config import Config as BotocoreConfig
from botocore.exceptions import ClientError
from loguru import logger
from types_aiobotocore_s3.client import S3Client as S3ClientType

from uniffy.core import env
from uniffy.core.storage import DEFAULT_CHUNK_SIZE, ObjectDeletionError, ObjectNotFoundError
from uniffy.infrastructure.storage.metrics import (
    S3_BYTES_TRANSFERRED,
    S3_OPERATION_DURATION,
    S3_OPERATION_ERRORS_TOTAL,
    S3_OPERATIONS_TOTAL,
)

logger = logger.bind(component="infrastructure.storage.s3")

# S3 answers a GET of a missing key with NoSuchKey; some compatible stores send a bare 404.
_MISSING_OBJECT_CODES = frozenset({"NoSuchKey", "404"})
# A HEAD answer has no body, so botocore reports the status as the code.
_MISSING_BUCKET_CODES = frozenset({"NoSuchBucket", "404"})
_REFUSED_BUCKET_CODES = frozenset({"AccessDenied", "403"})


def _raise_for_refused_keys(response: dict[str, Any]) -> None:
    """A bulk delete answers 200 even when single keys failed; those are named in the body."""
    refused = response.get("Errors") or []
    if refused:
        raise ObjectDeletionError(len(refused))


@dataclass(frozen=True, slots=True)
class S3Config:
    """S3 connection configuration."""

    endpoint_url: str
    access_key: str
    secret_key: str
    bucket_name: str
    region: str = "us-east-1"
    use_ssl: bool = False

    connect_timeout: int = 10
    read_timeout: int = 30
    max_retries: int = 3
    max_pool_connections: int = 64

    @classmethod
    def from_env(cls) -> S3Config:
        return cls(
            endpoint_url=env.text("UNIFFY_S3_ENDPOINT_URL", "http://localhost:9000"),
            access_key=env.text("UNIFFY_S3_ACCESS_KEY", "minioadmin"),
            secret_key=env.text("UNIFFY_S3_SECRET_KEY", "minioadmin"),
            bucket_name=env.text("UNIFFY_S3_BUCKET_NAME", "uniffy-files"),
            region=env.text("UNIFFY_S3_REGION", "us-east-1"),
            use_ssl=env.flag("UNIFFY_S3_USE_SSL", False),
            connect_timeout=env.integer("UNIFFY_S3_CONNECT_TIMEOUT_SECONDS", 10),
            read_timeout=env.integer("UNIFFY_S3_READ_TIMEOUT_SECONDS", 30),
            max_retries=env.integer("UNIFFY_S3_MAX_RETRIES", 3),
            max_pool_connections=env.integer("UNIFFY_S3_MAX_POOL_CONNECTIONS", 64),
        )


class S3Storage:
    """Async aioboto3 wrapper covering simple + streaming + multipart S3 operations."""

    def __init__(self, config: S3Config | None = None) -> None:
        self.config = config or S3Config.from_env()
        self._session = aioboto3.Session()
        self._botocore_config = BotocoreConfig(
            connect_timeout=self.config.connect_timeout,
            read_timeout=self.config.read_timeout,
            retries={
                "max_attempts": self.config.max_retries,
                "mode": "adaptive",
            },
            max_pool_connections=self.config.max_pool_connections,
        )
        self._client: S3ClientType | None = None
        self._client_stack: AsyncExitStack | None = None
        self._client_loop: asyncio.AbstractEventLoop | None = None
        self._client_lock: asyncio.Lock | None = None

    @property
    def bucket_name(self) -> str:
        return self.config.bucket_name

    async def prepare(self) -> None:
        bucket = self.config.bucket_name
        if await self._bucket_is_missing():
            logger.info(f"Creating bucket {bucket}")
            async with self._get_client() as client:
                await client.create_bucket(Bucket=bucket)
        logger.info(f"Bucket {bucket} is ready")

    async def startup(self) -> None:
        if await self._bucket_is_missing():
            raise RuntimeError(
                f"Bucket {self.config.bucket_name} does not exist. Run `python -m uniffy migrate`."
            )
        logger.info("S3 storage initialized")

    async def _bucket_is_missing(self) -> bool:
        async with self._get_client() as client:
            try:
                await client.head_bucket(Bucket=self.config.bucket_name)
            except ClientError as error:
                code = error.response.get("Error", {}).get("Code")
                if code in _MISSING_BUCKET_CODES:
                    return True
                # A login limited to the objects may be refused here and still do its work.
                if code not in _REFUSED_BUCKET_CODES:
                    raise
        return False

    async def shutdown(self) -> None:
        stack, loop = self._client_stack, self._client_loop
        self._client = self._client_stack = self._client_loop = self._client_lock = None
        if stack is not None and loop is asyncio.get_running_loop():
            await stack.aclose()
        logger.info("S3 storage closed")

    def _open_client(self) -> AbstractAsyncContextManager[S3ClientType]:
        return self._session.client(
            "s3",
            endpoint_url=self.config.endpoint_url,
            aws_access_key_id=self.config.access_key,
            aws_secret_access_key=self.config.secret_key,
            region_name=self.config.region,
            use_ssl=self.config.use_ssl,
            config=self._botocore_config,
        )

    async def _shared_client(self) -> S3ClientType:
        # Building a client costs ~5 ms of event-loop CPU plus a new connection, which
        # serialises concurrent requests, so short calls share one pooled client per loop.
        loop = asyncio.get_running_loop()
        lock = self._client_lock
        if self._client_loop is not loop or lock is None:
            # A client belongs to the loop that opened it; a new loop opens its own.
            self._client, self._client_stack = None, None
            lock = asyncio.Lock()
            self._client_loop, self._client_lock = loop, lock
        client = self._client
        if client is not None:
            return client
        async with lock:
            client = self._client
            if client is None:
                stack = AsyncExitStack()
                client = await stack.enter_async_context(self._open_client())
                self._client, self._client_stack = client, stack
        return client

    @asynccontextmanager
    async def _get_client(self) -> AsyncGenerator[S3ClientType]:
        yield await self._shared_client()

    @asynccontextmanager
    async def _stream_client(self) -> AsyncGenerator[S3ClientType]:
        # A stream holds its connection until the reader finishes or walks away, so it
        # gets its own client and can never starve the shared pool.
        async with self._open_client() as client:
            yield client

    async def upload_bytes(
        self,
        key: str,
        data: bytes,
        content_type: str = "application/octet-stream",
    ) -> str:
        """Upload bytes to ``key``; returns the key."""
        start = time.perf_counter()
        S3_OPERATIONS_TOTAL.labels(operation="upload_bytes").inc()
        try:
            async with self._get_client() as client:
                await client.put_object(
                    Bucket=self.config.bucket_name,
                    Key=key,
                    Body=data,
                    ContentType=content_type,
                )
            S3_BYTES_TRANSFERRED.labels(direction="upload").inc(len(data))
            S3_OPERATION_DURATION.labels(operation="upload_bytes").observe(
                time.perf_counter() - start
            )
            logger.debug(f"Uploaded {len(data)} bytes to {key}")
            return key
        except Exception:
            S3_OPERATION_ERRORS_TOTAL.labels(operation="upload_bytes").inc()
            raise

    async def download_bytes(self, key: str) -> bytes:
        start = time.perf_counter()
        S3_OPERATIONS_TOTAL.labels(operation="download_bytes").inc()
        try:
            async with self._get_client() as client:
                response = await client.get_object(
                    Bucket=self.config.bucket_name,
                    Key=key,
                )
                async with response["Body"] as stream:
                    data = await stream.read()
            S3_BYTES_TRANSFERRED.labels(direction="download").inc(len(data))
            S3_OPERATION_DURATION.labels(operation="download_bytes").observe(
                time.perf_counter() - start
            )
            logger.debug(f"Downloaded {len(data)} bytes from {key}")
            return data
        except ClientError as error:
            S3_OPERATION_ERRORS_TOTAL.labels(operation="download_bytes").inc()
            if error.response.get("Error", {}).get("Code") in _MISSING_OBJECT_CODES:
                raise ObjectNotFoundError(key) from error
            raise
        except Exception:
            S3_OPERATION_ERRORS_TOTAL.labels(operation="download_bytes").inc()
            raise

    async def download_stream(
        self,
        key: str,
        chunk_size: int = DEFAULT_CHUNK_SIZE,
    ) -> AsyncIterator[tuple[bytes, int, int]]:
        """Stream ``key`` as ``(chunk, chunk_number, total_chunks)`` tuples."""
        start = time.perf_counter()
        S3_OPERATIONS_TOTAL.labels(operation="download_stream").inc()
        try:
            async with self._stream_client() as client:
                head = await client.head_object(
                    Bucket=self.config.bucket_name,
                    Key=key,
                )
                total_size = head["ContentLength"]
                total_chunks = (total_size + chunk_size - 1) // chunk_size

                response = await client.get_object(
                    Bucket=self.config.bucket_name,
                    Key=key,
                )

                chunk_number = 0
                body = response["Body"]
                async for chunk in body.iter_chunks(chunk_size=chunk_size):
                    chunk_number += 1
                    S3_BYTES_TRANSFERRED.labels(direction="download").inc(len(chunk))
                    yield chunk, chunk_number, total_chunks

            S3_OPERATION_DURATION.labels(operation="download_stream").observe(
                time.perf_counter() - start
            )
        except Exception:
            S3_OPERATION_ERRORS_TOTAL.labels(operation="download_stream").inc()
            raise

    async def get_object_info(self, key: str) -> dict:
        """``HEAD`` metadata for ``key`` (ContentLength, ContentType, etc.)."""
        async with self._get_client() as client:
            return await client.head_object(
                Bucket=self.config.bucket_name,
                Key=key,
            )

    async def download_range(
        self,
        key: str,
        start_byte: int | None = None,
        end_byte: int | None = None,
        chunk_size: int = DEFAULT_CHUNK_SIZE,
        *,
        etag: str | None = None,
    ) -> AsyncIterator[tuple[bytes, int, int, int]]:
        """HTTP-Range-style byte fetch yielding ``(chunk, total_size, range_start, range_end)``."""
        op_start = time.perf_counter()
        S3_OPERATIONS_TOTAL.labels(operation="download_range").inc()
        try:
            async with self._stream_client() as client:
                head = await client.head_object(
                    Bucket=self.config.bucket_name,
                    Key=key,
                )
                total_size = head["ContentLength"]

                start = start_byte if start_byte is not None else 0
                end = end_byte if end_byte is not None else total_size - 1

                start = max(0, min(start, total_size - 1))
                end = max(start, min(end, total_size - 1))

                range_header = f"bytes={start}-{end}"

                response = await client.get_object(
                    Bucket=self.config.bucket_name,
                    Key=key,
                    Range=range_header,
                    **({"IfMatch": etag} if etag is not None else {}),
                )

                body = response["Body"]
                async with body:
                    async for chunk in body.iter_chunks(chunk_size=chunk_size):
                        S3_BYTES_TRANSFERRED.labels(direction="download").inc(len(chunk))
                        yield chunk, total_size, start, end

            S3_OPERATION_DURATION.labels(operation="download_range").observe(
                time.perf_counter() - op_start
            )
        except Exception:
            S3_OPERATION_ERRORS_TOTAL.labels(operation="download_range").inc()
            raise

    async def create_multipart_upload(
        self,
        key: str,
        content_type: str = "application/octet-stream",
    ) -> str:
        """Initiate a multipart upload; returns the upload id."""
        start = time.perf_counter()
        S3_OPERATIONS_TOTAL.labels(operation="create_multipart_upload").inc()
        try:
            async with self._get_client() as client:
                response = await client.create_multipart_upload(
                    Bucket=self.config.bucket_name,
                    Key=key,
                    ContentType=content_type,
                )
            upload_id = response["UploadId"]
            S3_OPERATION_DURATION.labels(operation="create_multipart_upload").observe(
                time.perf_counter() - start
            )
            logger.debug(f"Created multipart upload {upload_id} for {key}")
            return upload_id
        except Exception:
            S3_OPERATION_ERRORS_TOTAL.labels(operation="create_multipart_upload").inc()
            raise

    async def upload_part(
        self,
        key: str,
        upload_id: str,
        part_number: int,
        data: bytes,
    ) -> str:
        """Upload one part (1-indexed); returns the part ETag."""
        start = time.perf_counter()
        S3_OPERATIONS_TOTAL.labels(operation="upload_part").inc()
        try:
            async with self._get_client() as client:
                response = await client.upload_part(
                    Bucket=self.config.bucket_name,
                    Key=key,
                    UploadId=upload_id,
                    PartNumber=part_number,
                    Body=data,
                )
            etag = response["ETag"]
            S3_BYTES_TRANSFERRED.labels(direction="upload").inc(len(data))
            S3_OPERATION_DURATION.labels(operation="upload_part").observe(
                time.perf_counter() - start
            )
            logger.debug(f"Uploaded part {part_number} ({len(data)} bytes) for upload {upload_id}")
            return etag
        except Exception:
            S3_OPERATION_ERRORS_TOTAL.labels(operation="upload_part").inc()
            raise

    async def complete_multipart_upload(
        self,
        key: str,
        upload_id: str,
        parts: list[dict],
    ) -> str:
        """Complete a multipart upload; returns the object ETag."""
        start = time.perf_counter()
        S3_OPERATIONS_TOTAL.labels(operation="complete_multipart_upload").inc()
        try:
            sorted_parts = sorted(parts, key=lambda p: p["PartNumber"])

            async with self._get_client() as client:
                response = await client.complete_multipart_upload(
                    Bucket=self.config.bucket_name,
                    Key=key,
                    UploadId=upload_id,
                    MultipartUpload={"Parts": sorted_parts},
                )
            etag = response.get("ETag", "")
            S3_OPERATION_DURATION.labels(operation="complete_multipart_upload").observe(
                time.perf_counter() - start
            )
            # The key ends in the file's name, so only the debug line of its creation carries it.
            logger.info("Completed multipart upload", upload_id=upload_id)
            return etag
        except Exception:
            S3_OPERATION_ERRORS_TOTAL.labels(operation="complete_multipart_upload").inc()
            raise

    async def abort_multipart_upload(
        self,
        key: str,
        upload_id: str,
    ) -> None:
        """Abort an in-progress multipart upload."""
        start = time.perf_counter()
        S3_OPERATIONS_TOTAL.labels(operation="abort_multipart_upload").inc()
        try:
            async with self._get_client() as client:
                await client.abort_multipart_upload(
                    Bucket=self.config.bucket_name,
                    Key=key,
                    UploadId=upload_id,
                )
            S3_OPERATION_DURATION.labels(operation="abort_multipart_upload").observe(
                time.perf_counter() - start
            )
            logger.info("Aborted multipart upload", upload_id=upload_id)
        except Exception:
            S3_OPERATION_ERRORS_TOTAL.labels(operation="abort_multipart_upload").inc()
            raise

    async def list_multipart_parts(
        self,
        key: str,
        upload_id: str,
    ) -> list[dict]:
        """List parts already uploaded for a multipart upload."""
        async with self._get_client() as client:
            response = await client.list_parts(
                Bucket=self.config.bucket_name,
                Key=key,
                UploadId=upload_id,
            )
        return response.get("Parts", [])

    async def copy_object(
        self,
        source_key: str,
        destination_key: str,
        content_type: str | None = None,
    ) -> str:
        """Copy ``source_key`` to ``destination_key`` within the same bucket."""
        start = time.perf_counter()
        S3_OPERATIONS_TOTAL.labels(operation="copy_object").inc()
        try:
            async with self._get_client() as client:
                copy_source = {"Bucket": self.config.bucket_name, "Key": source_key}

                extra_args = {}
                if content_type:
                    extra_args["ContentType"] = content_type
                    extra_args["MetadataDirective"] = "REPLACE"

                await client.copy_object(
                    Bucket=self.config.bucket_name,
                    Key=destination_key,
                    CopySource=copy_source,
                    **extra_args,
                )
            S3_OPERATION_DURATION.labels(operation="copy_object").observe(
                time.perf_counter() - start
            )
            logger.debug(f"Copied object {source_key} to {destination_key}")
            return destination_key
        except Exception:
            S3_OPERATION_ERRORS_TOTAL.labels(operation="copy_object").inc()
            raise

    async def delete_object(self, key: str) -> None:
        start = time.perf_counter()
        S3_OPERATIONS_TOTAL.labels(operation="delete_object").inc()
        try:
            async with self._get_client() as client:
                await client.delete_object(
                    Bucket=self.config.bucket_name,
                    Key=key,
                )
            S3_OPERATION_DURATION.labels(operation="delete_object").observe(
                time.perf_counter() - start
            )
            logger.debug(f"Deleted object {key}")
        except Exception:
            S3_OPERATION_ERRORS_TOTAL.labels(operation="delete_object").inc()
            raise

    async def delete_objects(self, keys: list[str]) -> None:
        """Delete multiple keys in one call."""
        if not keys:
            return

        start = time.perf_counter()
        S3_OPERATIONS_TOTAL.labels(operation="delete_objects").inc()
        try:
            async with self._get_client() as client:
                response = await client.delete_objects(
                    Bucket=self.config.bucket_name,
                    Delete={"Objects": [{"Key": k} for k in keys]},
                )
            _raise_for_refused_keys(response)
            S3_OPERATION_DURATION.labels(operation="delete_objects").observe(
                time.perf_counter() - start
            )
            logger.debug(f"Deleted {len(keys)} objects")
        except Exception:
            S3_OPERATION_ERRORS_TOTAL.labels(operation="delete_objects").inc()
            raise

    async def delete_prefix(self, prefix: str) -> int:
        """Listing restarts from the top each round, because every round deletes what it listed."""
        if not prefix.strip("/"):
            raise ValueError("Refusing to delete an empty key prefix")

        start = time.perf_counter()
        S3_OPERATIONS_TOTAL.labels(operation="delete_prefix").inc()
        deleted = 0
        try:
            async with self._get_client() as client:
                while True:
                    page = await client.list_objects_v2(
                        Bucket=self.config.bucket_name, Prefix=prefix, MaxKeys=1000
                    )
                    keys = [item["Key"] for item in page.get("Contents", [])]
                    if not keys:
                        break
                    response = await client.delete_objects(
                        Bucket=self.config.bucket_name,
                        Delete={"Objects": [{"Key": key} for key in keys]},
                    )
                    # A refused key is listed again next round, so going on would never end.
                    _raise_for_refused_keys(response)
                    deleted += len(keys)
            S3_OPERATION_DURATION.labels(operation="delete_prefix").observe(
                time.perf_counter() - start
            )
            logger.debug(f"Deleted {deleted} objects under {prefix}")
        except Exception:
            S3_OPERATION_ERRORS_TOTAL.labels(operation="delete_prefix").inc()
            raise
        return deleted

    async def iter_keys(self, prefix: str) -> AsyncIterator[str]:
        if not prefix.strip("/"):
            raise ValueError("Refusing to list an empty key prefix")

        S3_OPERATIONS_TOTAL.labels(operation="iter_keys").inc()
        token: str | None = None
        try:
            async with self._get_client() as client:
                while True:
                    arguments: dict[str, str] = {
                        "Bucket": self.config.bucket_name,
                        "Prefix": prefix,
                    }
                    if token is not None:
                        arguments["ContinuationToken"] = token
                    page = await client.list_objects_v2(**arguments, MaxKeys=1000)
                    for item in page.get("Contents", []):
                        yield item["Key"]
                    if not page.get("IsTruncated"):
                        return
                    token = page.get("NextContinuationToken")
        except Exception:
            S3_OPERATION_ERRORS_TOTAL.labels(operation="iter_keys").inc()
            raise

    async def object_exists(self, key: str) -> bool:
        start = time.perf_counter()
        S3_OPERATIONS_TOTAL.labels(operation="object_exists").inc()
        try:
            async with self._get_client() as client:
                try:
                    await client.head_object(
                        Bucket=self.config.bucket_name,
                        Key=key,
                    )
                    S3_OPERATION_DURATION.labels(operation="object_exists").observe(
                        time.perf_counter() - start
                    )
                    return True
                except client.exceptions.ClientError:
                    S3_OPERATION_DURATION.labels(operation="object_exists").observe(
                        time.perf_counter() - start
                    )
                    return False
        except Exception:
            S3_OPERATION_ERRORS_TOTAL.labels(operation="object_exists").inc()
            raise
