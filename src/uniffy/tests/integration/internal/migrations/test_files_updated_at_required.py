"""A file stored without an update time takes its creation time; the column requires one after."""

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
    _execute,
    _insert_organization,
    _insert_user,
    _migrate_to,
    _provision_to,
    _query,
    _run_alembic,
)

CREATED = datetime(2026, 1, 1, tzinfo=UTC)
EDITED = datetime(2026, 6, 1, tzinfo=UTC)
_COLUMN = (
    "SELECT is_nullable, column_default FROM information_schema.columns "
    "WHERE table_name = 'files_files' AND column_name = 'updated_at'"
)
_CHECK = "ck_files_files_updated_at_not_null"
_CHECKS = (
    "SELECT conname FROM pg_constraint "
    f"WHERE conrelid = 'files_files'::regclass AND conname = '{_CHECK}'"
)


async def _insert_file(
    session: AsyncSession,
    *,
    organization_id: UUID,
    owner_id: UUID,
    updated_at: datetime | None,
) -> UUID:
    """Write the file row revision 134 has, where nothing stops a NULL update time."""
    file_id = generate_id()
    await session.execute(
        text(
            "INSERT INTO files_files (id, organization_id, owner_id, filename, original_filename, "
            "mime_type, size_bytes, storage_key, storage_bucket, created_at, updated_at) "
            "VALUES (:id, :org, :owner, 'a.txt', 'a.txt', 'text/plain', 1, :key, 'bucket', "
            ":created, :updated)"
        ),
        {
            "id": file_id,
            "org": organization_id,
            "owner": owner_id,
            "key": f"files/{file_id}",
            "created": CREATED,
            "updated": updated_at,
        },
    )
    return file_id


async def test_missing_update_times_are_backfilled_and_then_required(
    scratch_database: str,
) -> None:
    await _provision_to(scratch_database, "134")
    engine = create_async_engine(get_database_url())
    try:
        async with AsyncSession(engine, expire_on_commit=False) as session:
            user_id = await _insert_user(session, username="filer", email="filer@example.test")
            await session.flush()
            org_id = await _insert_organization(session, name="Files", slug="files")
            missing = await _insert_file(
                session, organization_id=org_id, owner_id=user_id, updated_at=None
            )
            edited = await _insert_file(
                session, organization_id=org_id, owner_id=user_id, updated_at=EDITED
            )
            await session.commit()
    finally:
        await engine.dispose()

    # The CHECK an interrupted run leaves behind must not stop the next one.
    await _execute(
        f"ALTER TABLE files_files ADD CONSTRAINT {_CHECK} CHECK (updated_at IS NOT NULL) NOT VALID"
    )

    await _migrate_to("135")

    assert dict(await _query("SELECT id::text, updated_at FROM files_files")) == {
        str(missing): CREATED,
        str(edited): EDITED,
    }
    assert await _query(_COLUMN) == [("NO", "now()")]
    assert await _query(_CHECKS) == []

    config = Config(str(ALEMBIC_INI_PATH))
    config.attributes["configure_logger"] = False
    await _run_alembic(config, command.downgrade, "134")
    assert await _query(_COLUMN) == [("YES", None)]
    await _migrate_to("135")
    assert await _query(_COLUMN) == [("NO", "now()")]
