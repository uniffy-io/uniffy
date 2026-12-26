"""Permanent removal of a file's rows and of every object stored for it."""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.files.file import File
from uniffy.core.models.files.file_version import FileVersion
from uniffy.core.models.files.media_info import FileMediaInfo
from uniffy.core.models.files.rendition import FileRendition
from uniffy.core.storage import ObjectStorage
from uniffy.domains.files.jobs.settings import MEDIA_SETTINGS
from uniffy.domains.files.thumbnails import ThumbnailSource, get_thumbnail_key

# S3 refuses more than 1000 keys in one bulk delete.
_DELETE_BATCH = 500
_ROW_BATCH = 500


@dataclass(frozen=True, slots=True)
class StagedFilePurge:
    file_id: UUID
    organization_id: UUID
    owner_id: UUID
    folder_id: UUID | None
    size_bytes: int
    # Derived objects first and the file's own bytes last, so an interrupted run never
    # leaves a thumbnail or rendition behind without the source it came from.
    storage_keys: tuple[str, ...]
    # Set while a processing job may still write the thumbnail after the row is gone.
    late_thumbnail_key: str | None


async def stage_file_purge(session: AsyncSession, file: File) -> StagedFilePurge:
    (staged,) = await stage_file_purges(session, [file])
    return staged


async def stage_file_purges(session: AsyncSession, files: Sequence[File]) -> list[StagedFilePurge]:
    """Delete the files with their versions and media rows; the caller removes the named objects.

    No actor gate: the caller already decided the files go. Rows that point at a file from
    outside it (an attachment link, tags, search) stay with their owners.
    """
    staged: list[StagedFilePurge] = []
    for start in range(0, len(files), _ROW_BATCH):
        staged.extend(await _stage_batch(session, files[start : start + _ROW_BATCH]))
    return staged


async def _stage_batch(session: AsyncSession, files: Sequence[File]) -> list[StagedFilePurge]:
    file_ids = [file.id for file in files]
    thumbnails: dict[UUID, str | None] = {
        file_id: key
        for file_id, key in (
            await session.execute(
                select(FileMediaInfo.file_id, FileMediaInfo.thumbnail_key).where(
                    FileMediaInfo.file_id.in_(file_ids)
                )
            )
        ).all()
    }
    derived: dict[UUID, list[str | None]] = {file.id: [] for file in files}
    for file_id, key in (
        await session.execute(
            select(FileRendition.file_id, FileRendition.storage_key).where(
                FileRendition.file_id.in_(file_ids)
            )
        )
    ).all():
        derived[file_id].append(key)
    for file_id, key in (
        await session.execute(
            select(FileVersion.file_id, FileVersion.storage_key).where(
                FileVersion.file_id.in_(file_ids)
            )
        )
    ).all():
        derived[file_id].append(key)

    staged: list[StagedFilePurge] = []
    for file in files:
        recorded_thumbnail = thumbnails.get(file.id)
        candidates = [recorded_thumbnail, file.playback_key, *derived[file.id]]
        keys = dict.fromkeys(key for key in candidates if key and key != file.storage_key)
        thumbnail = ThumbnailSource(
            file_id=file.id,
            key=recorded_thumbnail,
            version=file.version,
            thumbnail_status=file.thumbnail_status,
            extraction_status=file.extraction_status,
        )
        staged.append(
            StagedFilePurge(
                file_id=file.id,
                organization_id=file.organization_id,
                owner_id=file.owner_id,
                folder_id=file.folder_id,
                size_bytes=file.size_bytes,
                storage_keys=(*keys, file.storage_key),
                late_thumbnail_key=(
                    None if thumbnail.settled else get_thumbnail_key(file.organization_id, file.id)
                ),
            )
        )
        # A file points at its current version, so the reference goes before the versions do.
        file.current_version_id = None
    await session.flush()
    await session.execute(
        delete(FileVersion)
        .where(FileVersion.file_id.in_(file_ids))
        .execution_options(synchronize_session=False)
    )
    for file in files:
        await session.delete(file)
    await session.flush()
    return staged


async def remove_stored_objects(storage: ObjectStorage, purges: Sequence[StagedFilePurge]) -> None:
    keys = list(dict.fromkeys(key for purge in purges for key in purge.storage_keys))
    for start in range(0, len(keys), _DELETE_BATCH):
        await storage.delete_objects(keys[start : start + _DELETE_BATCH])


async def stage_storage_cleanup(session: AsyncSession, purges: Sequence[StagedFilePurge]) -> None:
    """Record the objects as cleanup facts, so the rendition reaper removes whatever a crash
    between the commit and the storage calls leaves behind.
    """
    now = datetime.now(UTC)
    # Past the longest processing job, so the reaper runs after any job that outlived the file.
    after_processing = now + timedelta(seconds=MEDIA_SETTINGS.job_timeout + 120)
    due: dict[str, tuple[UUID, datetime]] = {}
    for purge in purges:
        for key in purge.storage_keys:
            due[key] = (purge.file_id, now)
        if purge.late_thumbnail_key is not None:
            due[purge.late_thumbnail_key] = (purge.file_id, after_processing)
    if due:
        await session.execute(
            pg_insert(FileRendition)
            .values([
                {"storage_key": key, "file_id": file_id, "expires_at": expires_at}
                for key, (file_id, expires_at) in due.items()
            ])
            .on_conflict_do_nothing()
        )


async def finish_storage_cleanup(
    session: AsyncSession, storage: ObjectStorage, purges: Sequence[StagedFilePurge]
) -> None:
    """Runs after the purge committed; the caller commits the settled cleanup facts."""
    keys = list(dict.fromkeys(key for purge in purges for key in purge.storage_keys))
    if not keys:
        return
    await remove_stored_objects(storage, purges)
    # A job still running holds a fact that expires later; the reaper collects its output.
    await session.execute(
        delete(FileRendition).where(
            FileRendition.storage_key.in_(keys),
            FileRendition.expires_at <= datetime.now(UTC),
        )
    )
