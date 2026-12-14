"""Own file-processing status selection and deterministic ARQ identities."""

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import inspect
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import set_attribute

from uniffy.core.jobs import JobRef
from uniffy.core.models.files.file import (
    ExtractionStatus,
    File,
    PlaybackStatus,
    ThumbnailStatus,
    TranscodeStatus,
)
from uniffy.domains.files.jobs.contracts import (
    EXTRACT_AUDIO_METADATA,
    EXTRACT_DOCUMENT_CONTENT,
    EXTRACT_IMAGE_METADATA,
    GENERATE_IMAGE_THUMBNAIL,
    GENERATE_PDF_THUMBNAIL,
    GENERATE_PLAYBACK_RENDITION,
    GENERATE_VIDEO_THUMBNAIL,
    TRANSCODE_VIDEO_TO_MP4,
)
from uniffy.domains.files.jobs.mime import (
    get_jobs_for_mime_type,
    supports_extraction,
    supports_thumbnail,
)

_THUMBNAIL_JOB_REFS = frozenset({
    GENERATE_IMAGE_THUMBNAIL,
    GENERATE_PDF_THUMBNAIL,
    GENERATE_VIDEO_THUMBNAIL,
})
_EXTRACTION_JOB_REFS = frozenset({
    EXTRACT_IMAGE_METADATA,
    EXTRACT_AUDIO_METADATA,
    EXTRACT_DOCUMENT_CONTENT,
})
_PROCESSING_JOB_REFS = (
    _THUMBNAIL_JOB_REFS
    | _EXTRACTION_JOB_REFS
    | {TRANSCODE_VIDEO_TO_MP4, GENERATE_PLAYBACK_RENDITION}
)
_PROCESSING_COLUMNS = frozenset({
    "thumbnail_status",
    "extraction_status",
    "transcode_status",
    "playback_status",
    "playback_key",
    "playback_version",
    "playback_attempts",
    "playback_started_at",
    "playback_error",
    "processing_changed_at",
})


def initial_thumbnail_status(mime_type: str) -> ThumbnailStatus:
    if supports_thumbnail(mime_type):
        return ThumbnailStatus.PENDING
    return ThumbnailStatus.SKIPPED


def initial_extraction_status(mime_type: str) -> ExtractionStatus:
    if supports_extraction(mime_type):
        return ExtractionStatus.PENDING
    return ExtractionStatus.SKIPPED


def initial_transcode_status(mime_type: str, filename: str) -> TranscodeStatus:
    if mime_type.split(";")[0].strip().lower() == "video/webm" and filename.lower().endswith(".mp4"):  # noqa: PLR2004 - MIME boundary.
        return TranscodeStatus.PENDING
    return TranscodeStatus.NOT_NEEDED


def initial_playback_status(
    mime_type: str, transcode_status: TranscodeStatus = TranscodeStatus.NOT_NEEDED
) -> PlaybackStatus:
    if (
        mime_type.split(";")[0].strip().lower().startswith("video/")
        and transcode_status == TranscodeStatus.NOT_NEEDED
    ):
        return PlaybackStatus.PENDING
    return PlaybackStatus.NOT_NEEDED


def reset_playback(file: File) -> None:
    file.playback_status = initial_playback_status(file.mime_type, file.transcode_status)
    file.playback_key = None
    file.playback_version = None
    file.playback_attempts = 0
    file.playback_started_at = None
    file.playback_error = None


def restart_processing(file: File, now: datetime) -> None:
    """Start every processing step over for new file bytes."""
    file.extraction_status = initial_extraction_status(file.mime_type)
    file.thumbnail_status = initial_thumbnail_status(file.mime_type)
    file.transcode_status = initial_transcode_status(file.mime_type, file.filename)
    reset_playback(file)
    file.processing_changed_at = now


async def commit_processing(session: AsyncSession, file: File) -> None:
    """Commit a processing status change without moving the file's modified time.

    Call it right after the status assignment: a flush in between (any ``session.execute``
    autoflushes) writes the change with a new ``updated_at``. A change to any other column is a
    content change and moves ``updated_at`` as usual.
    """
    file.processing_changed_at = datetime.now(UTC)
    state = inspect(file)
    changed = {
        prop.key for prop in state.mapper.column_attrs if state.attrs[prop.key].history.has_changes()
    }
    if changed <= _PROCESSING_COLUMNS:
        # Writing the column back to itself skips the ORM onupdate without overwriting a
        # concurrent edit's time, but expires the attribute, and an async read of an expired
        # attribute fails.
        set_attribute(file, "updated_at", File.updated_at)
        await session.flush()
        await session.refresh(file, ["updated_at"])
    await session.commit()


def pending_jobs_for_file(file: File) -> tuple[JobRef, ...]:
    pending: list[JobRef] = []
    for ref in get_jobs_for_mime_type(file.mime_type or ""):
        is_unfinished = (
            (
                ref in _THUMBNAIL_JOB_REFS
                and file.thumbnail_status in (ThumbnailStatus.PENDING, ThumbnailStatus.PROCESSING)
            )
            or (
                ref in _EXTRACTION_JOB_REFS
                and file.extraction_status in (ExtractionStatus.PENDING, ExtractionStatus.PROCESSING)
            )
            or (
                ref is TRANSCODE_VIDEO_TO_MP4
                and file.transcode_status in (TranscodeStatus.PENDING, TranscodeStatus.PROCESSING)
            )
            or (
                ref is GENERATE_PLAYBACK_RENDITION
                and file.playback_status in (PlaybackStatus.PENDING, PlaybackStatus.PROCESSING)
            )
        )
        if is_unfinished:
            pending.append(ref)
    return tuple(pending)


def file_processing_job_id(ref: JobRef, file_id: UUID | str, version: int) -> str:
    if ref not in _PROCESSING_JOB_REFS:
        raise ValueError(f"Job is not a file-processing ref: {ref.name}")
    return f"file-processing:{ref.name}:{file_id}:{version}"
