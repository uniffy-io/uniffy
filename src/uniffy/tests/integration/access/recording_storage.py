"""An in-memory object store that records what an erasure or a purge removed."""

from collections.abc import AsyncIterator

from uniffy.core.storage import ObjectNotFoundError


class RecordingStorage:
    def __init__(self) -> None:
        self.deleted: list[str] = []
        self.prefixes: list[str] = []
        self.aborted: list[tuple[str, str]] = []
        self.objects: dict[str, bytes] = {}

    async def delete_object(self, key: str) -> None:
        self.deleted.append(key)
        self.objects.pop(key, None)

    async def delete_objects(self, keys: list[str]) -> None:
        self.deleted.extend(keys)

    async def delete_prefix(self, prefix: str) -> int:
        self.prefixes.append(prefix)
        return 0

    async def abort_multipart_upload(self, key: str, upload_id: str) -> None:
        self.aborted.append((key, upload_id))

    async def upload_bytes(self, key: str, data: bytes, content_type: str = "") -> str:
        self.objects[key] = data
        return key

    async def download_bytes(self, key: str) -> bytes:
        if key not in self.objects:
            raise ObjectNotFoundError(key)
        return self.objects[key]

    async def iter_keys(self, prefix: str) -> AsyncIterator[str]:
        for key in sorted(self.objects):
            if key.startswith(prefix):
                yield key
