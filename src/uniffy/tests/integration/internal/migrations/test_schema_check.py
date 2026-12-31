"""The check every process makes before it serves, against real databases."""

import asyncpg
import pytest

from uniffy.core.types import generate_id
from uniffy.infrastructure.database.schema import (
    SchemaNotReadyError,
    require_schema,
    run_migrations,
    wait_for_schema,
)
from uniffy.infrastructure.database.session import get_database_url, migration_login
from uniffy.tests.integration.internal.migrations.test_migration_run import (
    _execute,
    _head_revision,
    _provision_to,
    _query,
)

_ADD_KEY = (
    "INSERT INTO deployment_encryption_keys (id, version, wrapped_dek, is_active, created_at) "
    "VALUES (gen_random_uuid(), 1, 'wrapped', $1, now())"
)


async def test_an_empty_database_is_not_ready(scratch_database: str) -> None:
    with pytest.raises(SchemaNotReadyError, match="has no schema"):
        await require_schema()


# The table of the deployment key arrives with migration 044.
@pytest.mark.parametrize("revision", ["010", "150"])
async def test_an_older_schema_is_not_ready(scratch_database: str, revision: str) -> None:
    await _provision_to(scratch_database, revision)

    with pytest.raises(SchemaNotReadyError, match=f"{revision} and this build needs"):
        await require_schema()


async def test_the_newest_schema_is_ready_once_the_first_run_is_complete(
    scratch_database: str,
) -> None:
    await run_migrations()
    with pytest.raises(SchemaNotReadyError, match="no deployment key"):
        await require_schema()

    await _execute(_ADD_KEY, False)
    with pytest.raises(SchemaNotReadyError, match="no deployment key"):
        await require_schema()

    await _execute("UPDATE deployment_encryption_keys SET is_active = true")
    await require_schema()

    await _execute("UPDATE alembic_version SET version_num = 'from-a-newer-release'")
    await require_schema()


async def test_a_database_that_does_not_exist_yet_is_waited_for(
    database_reachable: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("UNIFFY_POSTGRES_DATABASE", f"uniffy_missing_{generate_id().hex}")

    with pytest.raises(SchemaNotReadyError, match="could not be checked"):
        await wait_for_schema(0)


async def test_an_owner_without_superuser_rights_migrates(
    scratch_database: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    owner = f"uniffy_owner_{generate_id().hex}"
    password = "p@ss:w/rd#?%"
    admin = await asyncpg.connect(get_database_url().replace("+asyncpg", ""))
    try:
        await admin.execute(f"CREATE ROLE {owner} LOGIN PASSWORD '{password}'")
        await admin.execute(f'ALTER DATABASE "{scratch_database}" OWNER TO {owner}')
        monkeypatch.setenv("UNIFFY_POSTGRES_MIGRATION_USER", owner)
        monkeypatch.setenv("UNIFFY_POSTGRES_MIGRATION_PASSWORD", password)
        with monkeypatch.context() as patch, migration_login():
            patch.setenv("UNIFFY_POSTGRES_USER", "nobody")
            await run_migrations()

        assert await _query("SELECT version_num FROM alembic_version") == [(_head_revision(),)]
        assert await _query(
            "SELECT DISTINCT tableowner::text FROM pg_tables WHERE schemaname = 'public'"
        ) == [(owner,)]
    finally:
        await admin.execute(f"REASSIGN OWNED BY {owner} TO CURRENT_USER")
        await admin.execute(f"DROP OWNED BY {owner}")
        await admin.execute(f'ALTER DATABASE "{scratch_database}" OWNER TO CURRENT_USER')
        await admin.execute(f"DROP ROLE {owner}")
        await admin.close()
