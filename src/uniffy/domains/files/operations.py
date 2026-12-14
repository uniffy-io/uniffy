"""Stable public operations façade for files and folders."""

from collections.abc import Sequence
from datetime import datetime
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.errors import NotFoundError
from uniffy.core.models.files.file import ExtractionStatus, File, ThumbnailStatus, TranscodeStatus
from uniffy.core.models.files.file_version import FileVersion
from uniffy.core.models.files.multipart_upload import MultipartUpload
from uniffy.core.realtime.buffer import UpdateBuffer
from uniffy.core.search.indexer import SearchIndexer
from uniffy.core.storage import ObjectStorage
from uniffy.core.types import (
    AccessMode,
    ContentRole,
)
from uniffy.domains.files.attachments.access import can_view_attached_file
from uniffy.domains.files.folders.operations import FolderOperations
from uniffy.domains.files.items import FileMutationOperations
from uniffy.domains.files.listing import DEFAULT_PAGE_SIZE, FileListPage, FileListQuery
from uniffy.domains.files.queries import FileQueryOperations
from uniffy.domains.files.registration import register_file_content
from uniffy.domains.files.search import FileSearchOperations
from uniffy.domains.files.thumbnails import ThumbnailSource, thumbnail_source_query
from uniffy.domains.files.trash import FileTrashOperations
from uniffy.domains.files.trash_listing import TrashPage, TrashReader
from uniffy.domains.files.uploads import (
    FileUploadOperations,
    _file_uploaded_audit_enabled,
    calculate_chunk_size,
)
from uniffy.domains.files.versions.operations import FileVersionOperations

__all__ = [
    "FileOperations",
    "FolderOperations",
    "_file_uploaded_audit_enabled",
    "calculate_chunk_size",
]


class FileOperations(FileSearchOperations):
    def __init__(
        self,
        session: AsyncSession,
        storage: ObjectStorage | None = None,
        search_indexer: SearchIndexer | None = None,
    ) -> None:
        register_file_content()
        super().__init__(session, search_indexer)
        self._storage = storage
        self.uploads = FileUploadOperations(self)
        self.versions = FileVersionOperations(self)
        self.items = FileMutationOperations(self)
        self.queries = FileQueryOperations(self)
        self.trash = FileTrashOperations(self)

    @property
    def storage(self) -> ObjectStorage:
        if self._storage is None:
            raise RuntimeError("Object storage is required for this file operation")
        return self._storage

    async def _resolve_role(
        self,
        user_id: UUID,
        organization_id: UUID,
        content: File,
    ) -> ContentRole | None:
        role = await super()._resolve_role(user_id, organization_id, content)
        if role is not None:
            return role
        if await can_view_attached_file(
            self.session,
            user_id=user_id,
            organization_id=organization_id,
            file_id=content.id,
        ):
            return ContentRole.VIEWER
        return None

    async def get_thumbnail_source(
        self,
        user_id: UUID,
        organization_id: UUID,
        file_id: UUID,
    ) -> ThumbnailSource:
        """``get_by_id``'s gate on a row carrying only what a thumbnail read needs."""
        row = (await self.session.execute(thumbnail_source_query(file_id, organization_id))).first()
        if row is None or row[0].is_deleted:
            raise NotFoundError(self.content_type.value, file_id)
        file, thumbnail_key = row
        await self._require_view(user_id, organization_id, file)
        return ThumbnailSource(
            file_id=file.id,
            key=thumbnail_key,
            version=file.version,
            thumbnail_status=file.thumbnail_status,
            extraction_status=file.extraction_status,
        )

    async def initiate_upload(
        self,
        user_id: UUID,
        organization_id: UUID,
        filename: str,
        mime_type: str,
        total_size: int,
        folder_id: UUID | None = None,
        access_mode: AccessMode | None = None,
        baseline_role: ContentRole | None = None,
    ) -> MultipartUpload:
        return await self.uploads.initiate_upload(
            user_id,
            organization_id,
            filename,
            mime_type,
            total_size,
            folder_id,
            access_mode,
            baseline_role,
        )

    async def get_upload_status(self, upload_id: UUID) -> MultipartUpload | None:
        return await self.uploads.get_upload_status(upload_id)

    async def record_chunk_completed(
        self,
        upload_id: UUID,
        part_number: int,
        etag: str,
        size: int,
    ) -> MultipartUpload:
        return await self.uploads.record_chunk_completed(upload_id, part_number, etag, size)

    async def list_completed_part_numbers(self, upload_id: UUID) -> list[int]:
        return await self.uploads.list_completed_part_numbers(upload_id)

    async def complete_upload(
        self,
        upload_id: UUID,
        user_id: UUID,
        tag_ids: list[UUID] | None = None,
        version_of_file_id: UUID | None = None,
    ) -> File:
        return await self.uploads.complete_upload(
            upload_id,
            user_id,
            tag_ids,
            version_of_file_id,
        )

    async def restore_file_version(
        self,
        user_id: UUID,
        organization_id: UUID,
        file_id: UUID,
        version_id: UUID,
    ) -> File:
        return await self.versions.restore_file_version(
            user_id,
            organization_id,
            file_id,
            version_id,
        )

    async def prune_file_versions(self, file: File) -> None:
        await self.versions.prune_file_versions(file)

    async def _enqueue_processing_jobs(self, file: File) -> None:
        await FileUploadOperations._enqueue_processing_jobs(file)

    async def abort_upload(self, upload_id: UUID, user_id: UUID) -> bool:
        return await self.uploads.abort_upload(upload_id, user_id)

    def _get_initial_transcode_status(self, mime_type: str, filename: str) -> TranscodeStatus:
        return FileUploadOperations._get_initial_transcode_status(mime_type, filename)

    def _get_initial_extraction_status(self, mime_type: str) -> ExtractionStatus:
        return FileUploadOperations._get_initial_extraction_status(mime_type)

    def _get_initial_thumbnail_status(self, mime_type: str) -> ThumbnailStatus:
        return FileUploadOperations._get_initial_thumbnail_status(mime_type)

    async def update(
        self,
        user_id: UUID,
        organization_id: UUID,
        file_id: UUID,
        filename: str | None = None,
        tag_ids: list[UUID] | None = None,
        description: str | None = None,
        *,
        buffer: UpdateBuffer,
    ) -> File:
        return await self.items.update(
            user_id,
            organization_id,
            file_id,
            filename,
            tag_ids,
            description,
            buffer=buffer,
        )

    async def move_file(
        self,
        user_id: UUID,
        organization_id: UUID,
        file_id: UUID,
        folder_id: UUID | None,
        refresh_stats: bool = True,
    ) -> File:
        return await self.items.move_file(
            user_id,
            organization_id,
            file_id,
            folder_id,
            refresh_stats,
        )

    async def delete(
        self,
        user_id: UUID,
        organization_id: UUID,
        file_id: UUID,
        permanent: bool = False,
    ) -> bool:
        return await self.items.delete(user_id, organization_id, file_id, permanent)

    async def restore(
        self,
        user_id: UUID,
        organization_id: UUID,
        file_id: UUID,
    ) -> File:
        return await self.items.restore(user_id, organization_id, file_id)

    async def list_trash_page(
        self,
        user_id: UUID,
        organization_id: UUID,
        *,
        folder_id: UUID | None = None,
        cursor: str | None = None,
        page_size: int = DEFAULT_PAGE_SIZE,
    ) -> TrashPage:
        return await TrashReader(self.session, self.access_query).page(
            user_id,
            organization_id,
            folder_id=folder_id,
            cursor=cursor,
            page_size=page_size,
        )

    async def list_files(
        self,
        user_id: UUID,
        organization_id: UUID,
        listing: FileListQuery,
        *,
        cursor: str | None = None,
        page_size: int = DEFAULT_PAGE_SIZE,
        count_total: bool = True,
    ) -> FileListPage:
        return await self.queries.list_files(
            user_id,
            organization_id,
            listing,
            cursor=cursor,
            page_size=page_size,
            count_total=count_total,
        )

    async def count_updates_by_day(
        self,
        user_id: UUID,
        organization_id: UUID,
        day_starts: Sequence[datetime],
    ) -> list[int]:
        return await self.queries.count_updates_by_day(user_id, organization_id, day_starts)

    def _explicit_grant_subquery(self, user_id: UUID, organization_id: UUID):
        return self.queries._explicit_grant_subquery(user_id, organization_id)

    async def _get_file_versions(self, file_id: UUID) -> list[FileVersion]:
        return await self.versions.list_versions(file_id)

    async def empty_trash(
        self,
        user_id: UUID,
        organization_id: UUID,
    ) -> tuple[int, int]:
        return await self.trash.empty_trash(user_id, organization_id)
