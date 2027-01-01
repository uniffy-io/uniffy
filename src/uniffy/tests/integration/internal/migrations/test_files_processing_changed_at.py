"""Files waiting on processing keep their staleness; status writes lose their indexes."""

from datetime import UTC, datetime
from uuid import UUID

from alembic import command
from alembic.config import Config
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from uniffy.core.types import generate_id
from uniffy.infrastructure.database.schema import ALEMBIC_INI_PATH
from uniffy.infrastructure.database.session import get_database_url
from uniffy.tests.integration.internal.migrations.test_migration_run import (
    _insert_organization,
    _insert_user,
    _migrate_to,
    _provision_to,
    _query,
    _run_alembic,
)

EDITED = datetime(2026, 6, 1, tzinfo=UTC)
_COLUMN = (
    "SELECT is_nullable, column_default FROM information_schema.columns "
    "WHERE table_name = 'files_files' AND column_name = 'processing_changed_at'"
)
_STATUS_INDEXES = (
    "SELECT indexname FROM pg_indexes WHERE tablename = 'files_files' "
    "AND indexname IN ('ix_files_files_thumbnail_status', 'ix_files_files_transcode_status', "
    "'ix_files_files_playback_status') ORDER BY indexname"
)
_ALL_STATUS_INDEXES = [
    ("ix_files_files_playback_status",),
    ("ix_files_files_thumbnail_status",),
    ("ix_files_files_transcode_status",),
]


async def _insert_file(
    session: AsyncSession,
    *,
    organization_id: UUID,
    owner_id: UUID,
    thumbnail_status: str,
) -> UUID:
    file_id = generate_id()
    await session.execute(
        text(
            "INSERT INTO files_files (id, organization_id, owner_id, filename, original_filename, "
            "mime_type, size_bytes, storage_key, storage_bucket, thumbnail_status, "
            "extraction_status, created_at, updated_at) "
            "VALUES (:id, :org, :owner, 'a.jpg', 'a.jpg', 'image/jpeg', 1, :key, 'bucket', "
            "CAST(:thumbnail AS thumbnailstatus), 'COMPLETED', :edited, :edited)"
        ),
        {
            "id": file_id,
            "org": organization_id,
            "owner": owner_id,
            "key": f"files/{file_id}",
            "thumbnail": thumbnail_status,
            "edited": EDITED,
        },
    )
    return file_id


async def test_unfinished_files_take_their_update_time_and_status_indexes_go(
    scratch_database: str,
) -> None:
    await _provision_to(scratch_database, "138")
    engine = create_async_engine(get_database_url())
    try:
        async with AsyncSession(engine, expire_on_commit=False) as session:
            user_id = await _insert_user(
                session, username="processor", email="processor@example.test"
            )
            await session.flush()
            org_id = await _insert_organization(session, name="Files", slug="files")
            pending = await _insert_file(
                session, organization_id=org_id, owner_id=user_id, thumbnail_status="PENDING"
            )
            processing = await _insert_file(
                session, organization_id=org_id, owner_id=user_id, thumbnail_status="PROCESSING"
            )
            finished = await _insert_file(
                session, organization_id=org_id, owner_id=user_id, thumbnail_status="COMPLETED"
            )
            await session.commit()
    finally:
        await engine.dispose()
    assert await _query(_STATUS_INDEXES) == _ALL_STATUS_INDEXES

    await _migrate_to("139")

    changed = dict(await _query("SELECT id::text, processing_changed_at FROM files_files"))
    assert changed[str(pending)] == EDITED
    assert changed[str(processing)] == EDITED
    assert changed[str(finished)] > EDITED
    assert await _query(_COLUMN) == [("NO", "now()")]
    assert await _query(_STATUS_INDEXES) == []

    config = Config(str(ALEMBIC_INI_PATH))
    config.attributes["configure_logger"] = False
    await _run_alembic(config, command.downgrade, "138")
    assert await _query(_COLUMN) == []
    assert await _query(_STATUS_INDEXES) == _ALL_STATUS_INDEXES
