"""Processing status writes leave a file's modified time alone; content changes still move it."""

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import Any
from unittest.mock import AsyncMock
from uuid import UUID

import pytest
import pytest_asyncio
from sqlalchemy import delete, select

from uniffy.core.models.files.file import (
    ExtractionStatus,
    File,
    PlaybackStatus,
    ThumbnailStatus,
    TranscodeStatus,
)
from uniffy.core.models.files.media_info import FileMediaInfo
from uniffy.core.models.files.rendition import FileRendition
from uniffy.core.storage import OBJECT_STORAGE_CTX_KEY
from uniffy.core.types import generate_id
from uniffy.domains.files.jobs import playback, transcode
from uniffy.domains.files.jobs.processing import commit_processing
from uniffy.domains.files.jobs.source import MEDIA_SOURCE_CTX_KEY
from uniffy.domains.files.jobs.thumbnails import generate_image_thumbnail
from uniffy.infrastructure.database import open_session

pytestmark = pytest.mark.asyncio(loop_scope="session")

EDITED = datetime(2026, 6, 1, tzinfo=UTC)

type MakeFile = Callable[..., Awaitable[File]]


@pytest_asyncio.fixture(loop_scope="session")
async def make_file(session, env) -> AsyncIterator[MakeFile]:
    created: list[UUID] = []

    async def make(**fields: Any) -> File:
        defaults: dict[str, Any] = {
            "filename": "photo.jpg",
            "original_filename": "photo.jpg",
            "mime_type": "image/jpeg",
            "extraction_status": ExtractionStatus.PENDING,
            "thumbnail_status": ThumbnailStatus.PENDING,
        }
        file = File(
            organization_id=env.org_id,
            owner_id=env.admin_id,
            size_bytes=10,
            storage_key=f"test/processing/{generate_id()}",
            storage_bucket="test",
            updated_at=EDITED,
            processing_changed_at=EDITED,
            **(defaults | fields),
        )
        session.add(file)
        await session.commit()
        created.append(file.id)
        return file

    try:
        yield make
    finally:
        await session.rollback()
        await session.execute(delete(FileRendition).where(FileRendition.file_id.in_(created)))
        await session.execute(delete(FileMediaInfo).where(FileMediaInfo.file_id.in_(created)))
        await session.execute(delete(File).where(File.id.in_(created)))
        await session.commit()


async def _stored(file_id: UUID) -> File:
    async with open_session() as db:
        return (await db.execute(select(File).where(File.id == file_id))).scalar_one()


async def test_a_status_write_keeps_the_modified_time(make_file: MakeFile) -> None:
    file_id = (await make_file()).id
    started = datetime.now(UTC)

    async with open_session() as db:
        file = await db.get(File, file_id)
        assert file is not None
        file.thumbnail_status = ThumbnailStatus.PROCESSING
        await commit_processing(db, file)
        # Loaded again, so reading it needs no lazy load.
        assert file.updated_at == EDITED

    stored = await _stored(file_id)
    assert stored.thumbnail_status == ThumbnailStatus.PROCESSING
    assert stored.updated_at == EDITED
    assert stored.processing_changed_at >= started


async def test_a_status_write_keeps_a_concurrent_edit_time(make_file: MakeFile) -> None:
    file_id = (await make_file()).id

    async with open_session() as job:
        file = await job.get(File, file_id)
        assert file is not None
        async with open_session() as user:
            renamed = await user.get(File, file_id)
            assert renamed is not None
            renamed.filename = "renamed.jpg"
            await user.commit()
            edited_at = renamed.updated_at
        file.thumbnail_status = ThumbnailStatus.PROCESSING
        await commit_processing(job, file)
        assert file.updated_at == edited_at

    stored = await _stored(file_id)
    assert stored.filename == "renamed.jpg"
    assert stored.updated_at == edited_at
    assert edited_at > EDITED


async def test_a_content_change_with_a_status_moves_the_modified_time(
    make_file: MakeFile,
) -> None:
    file_id = (await make_file()).id

    async with open_session() as db:
        file = await db.get(File, file_id)
        assert file is not None
        file.description = "edited"
        file.extraction_status = ExtractionStatus.COMPLETED
        await commit_processing(db, file)

    stored = await _stored(file_id)
    assert stored.description == "edited"
    assert stored.updated_at > EDITED


async def test_a_failed_thumbnail_keeps_the_modified_time(make_file: MakeFile) -> None:
    file = await make_file()
    storage = AsyncMock()
    storage.download_bytes.side_effect = RuntimeError("object unreadable")

    result = await generate_image_thumbnail(
        {OBJECT_STORAGE_CTX_KEY: storage, "job_try": 3}, str(file.id), str(file.organization_id)
    )

    assert result["status"] == "failed"
    stored = await _stored(file.id)
    assert stored.thumbnail_status == ThumbnailStatus.FAILED
    assert stored.updated_at == EDITED
    assert stored.processing_changed_at > EDITED
    async with open_session() as db:
        info = await db.get(FileMediaInfo, file.id)
    assert info is not None and info.thumbnail_error == "object unreadable"


async def test_a_playback_claim_and_finish_keep_the_modified_time(make_file: MakeFile) -> None:
    file = await make_file(
        mime_type="video/mp4",
        extraction_status=ExtractionStatus.SKIPPED,
        thumbnail_status=ThumbnailStatus.SKIPPED,
        playback_status=PlaybackStatus.PENDING,
    )

    claim = await playback.claim_playback(file.id, file.organization_id)
    assert claim is not None
    claimed = await _stored(file.id)
    assert claimed.playback_status == PlaybackStatus.PROCESSING
    assert claimed.updated_at == EDITED
    assert claimed.processing_changed_at > EDITED

    assert await playback.finish_playback(claim, PlaybackStatus.COMPLETED)
    finished = await _stored(file.id)
    assert finished.playback_status == PlaybackStatus.COMPLETED
    assert finished.updated_at == EDITED
    assert finished.processing_changed_at >= claimed.processing_changed_at


class _Sources:
    @asynccontextmanager
    async def open(self, _key: str, _max_bytes: int) -> AsyncIterator[object]:
        yield object()


async def test_a_cancelled_transcode_returns_to_pending_without_moving_the_modified_time(
    make_file: MakeFile, monkeypatch: pytest.MonkeyPatch
) -> None:
    file = await make_file(
        filename="recording.mp4",
        mime_type="video/webm",
        extraction_status=ExtractionStatus.SKIPPED,
        thumbnail_status=ThumbnailStatus.SKIPPED,
        transcode_status=TranscodeStatus.PENDING,
    )
    monkeypatch.setattr(transcode, "_acquire_lock", AsyncMock(return_value="owned"))
    monkeypatch.setattr(transcode, "_release_lock", AsyncMock())
    monkeypatch.setattr(transcode, "_run_ffmpeg", AsyncMock(side_effect=asyncio.CancelledError))

    with pytest.raises(asyncio.CancelledError):
        await transcode._transcode_video_to_mp4(
            {OBJECT_STORAGE_CTX_KEY: AsyncMock(), MEDIA_SOURCE_CTX_KEY: _Sources()},
            str(file.id),
            str(file.organization_id),
        )

    stored = await _stored(file.id)
    assert stored.transcode_status == TranscodeStatus.PENDING
    assert stored.updated_at == EDITED
    assert stored.processing_changed_at > EDITED
