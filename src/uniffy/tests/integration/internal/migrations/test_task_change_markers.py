"""Tasks that predate the change marker count as unchanged, and every later write marks them."""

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

_TRIGGERS = (
    "SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgrelid IN "
    "('projects_tasks'::regclass, 'tag_assignments'::regclass, 'tags'::regclass) ORDER BY tgname"
)
_COLUMN = (
    "SELECT is_nullable FROM information_schema.columns "
    "WHERE table_name = 'projects_tasks' AND column_name = 'change_xid'"
)


async def _write(*statements: tuple[str, dict]) -> None:
    engine = create_async_engine(get_database_url())
    try:
        async with AsyncSession(engine) as session:
            for statement, parameters in statements:
                await session.execute(text(statement), parameters)
            await session.commit()
    finally:
        await engine.dispose()


async def test_existing_tasks_start_unmarked_and_later_writes_mark_them(
    scratch_database: str,
) -> None:
    await _provision_to(scratch_database, "147")
    project, quiet, edited, tagged, deleted, tag = (generate_id() for _ in range(6))
    engine = create_async_engine(get_database_url())
    try:
        async with AsyncSession(engine, expire_on_commit=False) as session:
            user = await _insert_user(session, username="owner", email="owner@example.test")
            await session.flush()
            org = await _insert_organization(session, name="Markers", slug="markers")
            await session.execute(
                text(
                    "INSERT INTO projects_projects (id, organization_id, owner_id, name, slug, "
                    "description, icon, color, task_counter, is_deleted, created_at) VALUES "
                    "(:id, :org, :owner, 'Markers', 'MRK', '', 'x', '#000000', 4, false, now())"
                ),
                {"id": project, "org": org, "owner": user},
            )
            for number, task in enumerate((quiet, edited, tagged, deleted), start=1):
                await session.execute(
                    text(
                        "INSERT INTO projects_tasks (id, project_id, organization_id, owner_id, "
                        "title, number, created_at) VALUES "
                        "(:id, :project, :org, :owner, 'Task', :number, now())"
                    ),
                    {"id": task, "project": project, "org": org, "owner": user, "number": number},
                )
            await session.execute(
                text(
                    "INSERT INTO tags (id, organization_id, name, slug, created_at, updated_at) "
                    "VALUES (:id, :org, 'Tag', 'tag', now(), now())"
                ),
                {"id": tag, "org": org},
            )
            await session.commit()
    finally:
        await engine.dispose()

    await _migrate_to("148")
    assert await _query("SELECT DISTINCT change_xid::text FROM projects_tasks") == [("0",)]
    assert await _query(_COLUMN) == [("NO",)]

    await _write(
        ("UPDATE projects_tasks SET title = 'Edited' WHERE id = :id", {"id": edited}),
        (
            "INSERT INTO tag_assignments (tag_id, content_urn, content_type, sources) "
            "VALUES (:tag, :urn, 'TASK', '{manual}')",
            {"tag": tag, "urn": f"urn:uniffy:content:TASK:{tagged}"},
        ),
        ("DELETE FROM projects_tasks WHERE id = :id", {"id": deleted}),
    )

    unmarked = "SELECT id::text FROM projects_tasks WHERE change_xid = '0'"
    assert await _query(unmarked) == [(str(quiet),)]
    assert await _query("SELECT task_id::text FROM projects_task_removals") == [(str(deleted),)]

    config = Config(str(ALEMBIC_INI_PATH))
    config.attributes["configure_logger"] = False
    await _run_alembic(config, command.downgrade, "147")
    assert await _query(_COLUMN) == []
    assert await _query(_TRIGGERS) == []
    assert await _query("SELECT to_regclass('projects_task_removals')::text") == [(None,)]
    # Writes no longer reach for functions the downgrade dropped.
    await _write(("UPDATE tags SET name = 'Renamed' WHERE id = :id", {"id": tag}))
