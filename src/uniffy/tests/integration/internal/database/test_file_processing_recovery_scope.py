"""The file recovery sweep selects only live pending rows whose processing state went stale."""

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import delete

from uniffy.core.models.files.file import (
    ExtractionStatus,
    File,
    ThumbnailStatus,
    TranscodeStatus,
)
from uniffy.core.types import generate_id
from uniffy.domains.files.jobs.jobs import pending_file_processing_query

pytestmark = pytest.mark.asyncio(loop_scope="session")


def _file(env, *, changed_at: datetime, updated_at: datetime) -> File:
    suffix = generate_id().hex[:8]
    return File(
        organization_id=env.org_id,
        owner_id=env.admin_id,
        filename=f"itdb-recovery-{suffix}.txt",
        original_filename=f"itdb-recovery-{suffix}.txt",
        mime_type="text/plain",
        size_bytes=10,
        storage_key=f"itdb/recovery/{suffix}",
        storage_bucket="itdb",
        extraction_status=ExtractionStatus.PENDING,
        thumbnail_status=ThumbnailStatus.SKIPPED,
        transcode_status=TranscodeStatus.NOT_NEEDED,
        created_at=updated_at,
        updated_at=updated_at,
        processing_changed_at=changed_at,
    )


async def test_recovery_scope_excludes_fresh_deleted_and_terminal_rows(session, env) -> None:
    now = datetime.now(UTC)
    old = now - timedelta(minutes=10)
    # A recent rename moves updated_at but says nothing about stalled processing.
    stale_extraction = _file(env, changed_at=old, updated_at=now)
    stale_thumbnail = _file(env, changed_at=old + timedelta(seconds=1), updated_at=now)
    stale_thumbnail.mime_type = "image/jpeg"
    stale_thumbnail.extraction_status = ExtractionStatus.COMPLETED
    stale_thumbnail.thumbnail_status = ThumbnailStatus.PENDING
    stale_transcode = _file(env, changed_at=old + timedelta(seconds=2), updated_at=now)
    stale_transcode.extraction_status = ExtractionStatus.COMPLETED
    stale_transcode.transcode_status = TranscodeStatus.PENDING
    fresh = _file(env, changed_at=now, updated_at=old)
    deleted = _file(env, changed_at=old, updated_at=old)
    deleted.is_deleted = True
    terminal = _file(env, changed_at=old, updated_at=old)
    terminal.extraction_status = ExtractionStatus.COMPLETED
    rows = [stale_extraction, stale_thumbnail, stale_transcode, fresh, deleted, terminal]
    row_ids = [row.id for row in rows]
    session.add_all(rows)
    await session.commit()

    try:
        selected = (await session.execute(pending_file_processing_query(now))).scalars().all()
        assert {row.id for row in selected} == {
            stale_extraction.id,
            stale_thumbnail.id,
            stale_transcode.id,
        }

        cursor = (stale_extraction.processing_changed_at, stale_extraction.id)
        after = (await session.execute(pending_file_processing_query(now, cursor))).scalars().all()
        assert {row.id for row in after} == {stale_thumbnail.id, stale_transcode.id}
    finally:
        await session.rollback()
        await session.execute(delete(File).where(File.id.in_(row_ids)))
        await session.commit()
