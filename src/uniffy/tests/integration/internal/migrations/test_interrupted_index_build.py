"""An upgrade stopped during a concurrent index build finishes on the next start."""

import pytest
from alembic import op

from uniffy.tests.integration.internal.migrations.test_migration_run import (
    _migrate_to,
    _provision_to,
    _query,
)


@pytest.mark.parametrize(
    ("before", "revision", "index"),
    [
        ("146", "147", "ix_chat_threads_root_sender_id"),
        ("147", "148", "ix_projects_tasks_project_change"),
    ],
)
async def test_a_stopped_build_resumes(
    scratch_database: str, monkeypatch, before: str, revision: str, index: str
) -> None:
    await _provision_to(scratch_database, before)
    execute = op.execute

    def stopped(statement, *args, **kwargs):
        if "CREATE INDEX CONCURRENTLY" in str(statement):
            raise RuntimeError("stopped")
        return execute(statement, *args, **kwargs)

    with monkeypatch.context() as patched:
        patched.setattr(op, "execute", stopped)
        with pytest.raises(RuntimeError, match="stopped"):
            await _migrate_to(revision)

    await _migrate_to(revision)
    assert await _query("SELECT version_num FROM alembic_version") == [(revision,)]
    assert await _query(
        f"SELECT indisvalid FROM pg_index WHERE indexrelid = to_regclass('{index}')"
    ) == [(True,)]
