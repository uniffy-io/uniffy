"""The listing indexes match the model, replace a half built leftover, and come off on downgrade."""

import asyncpg
import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from uniffy.core.models.files.file import File
from uniffy.infrastructure.database.schema import ALEMBIC_INI_PATH
from uniffy.infrastructure.database.session import get_database_url
from uniffy.tests.integration.internal.migrations.test_files_updated_at_required import (
    CREATED,
    _insert_file,
)
from uniffy.tests.integration.internal.migrations.test_migration_run import (
    _execute,
    _insert_organization,
    _insert_user,
    _migrate_to,
    _provision_to,
    _query,
    _run_alembic,
)

_COLUMNS = {
    "ix_files_files_org_updated_at": "organization_id, updated_at, id",
    "ix_files_files_org_created_at": "organization_id, created_at, id",
    "ix_files_files_org_filename": "organization_id, lower((filename)::text), id",
    "ix_files_files_org_size": "organization_id, size_bytes, id",
    "ix_files_files_org_folder_updated_at": "organization_id, folder_id, updated_at, id",
    "ix_files_files_org_folder_created_at": "organization_id, folder_id, created_at, id",
    "ix_files_files_org_folder_filename": "organization_id, folder_id, lower((filename)::text), id",
    "ix_files_files_org_folder_size": "organization_id, folder_id, size_bytes, id",
}
_EXPECTED = {
    name: (
        f"CREATE INDEX {name} ON public.files_files USING btree ({columns}) "
        "WHERE (is_deleted = false)",
        True,
    )
    for name, columns in _COLUMNS.items()
}
_LISTING_INDEXES = (
    "SELECT c.relname, pg_get_indexdef(i.indexrelid), i.indisvalid FROM pg_index i "
    "JOIN pg_class c ON c.oid = i.indexrelid "
    "WHERE i.indrelid = 'files_files'::regclass AND c.relname LIKE 'ix\\_files\\_files\\_org\\_%'"
)


async def _listing_indexes() -> dict[str, tuple[str, bool]]:
    return {name: (definition, valid) for name, definition, valid in await _query(_LISTING_INDEXES)}


def test_the_model_declares_the_migrated_indexes() -> None:
    declared = {index.name for index in File.__table__.indexes}
    assert set(_EXPECTED) <= declared


async def test_listing_indexes_replace_a_failed_build_and_drop_on_downgrade(
    scratch_database: str,
) -> None:
    await _provision_to(scratch_database, "135")
    engine = create_async_engine(get_database_url())
    try:
        async with AsyncSession(engine, expire_on_commit=False) as session:
            user_id = await _insert_user(session, username="lister", email="lister@example.test")
            await session.flush()
            org_id = await _insert_organization(session, name="Lists", slug="lists")
            for _ in range(2):
                await _insert_file(
                    session, organization_id=org_id, owner_id=user_id, updated_at=CREATED
                )
            await session.commit()
    finally:
        await engine.dispose()

    # Two files share an organization, so this concurrent build fails and leaves its
    # index behind INVALID under a name the migration creates.
    with pytest.raises(asyncpg.UniqueViolationError):
        await _execute(
            "CREATE UNIQUE INDEX CONCURRENTLY ix_files_files_org_updated_at "
            "ON files_files (organization_id)"
        )
    assert await _listing_indexes() == {
        "ix_files_files_org_updated_at": (
            "CREATE UNIQUE INDEX ix_files_files_org_updated_at ON public.files_files "
            "USING btree (organization_id)",
            False,
        )
    }

    await _migrate_to("136")
    assert await _listing_indexes() == _EXPECTED

    config = Config(str(ALEMBIC_INI_PATH))
    config.attributes["configure_logger"] = False
    await _run_alembic(config, command.downgrade, "135")
    assert await _listing_indexes() == {}
    await _migrate_to("136")
    assert await _listing_indexes() == _EXPECTED
