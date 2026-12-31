"""Tasks reminded today stay reminded across the upgrade; the index follows the revision."""

from datetime import UTC, datetime, timedelta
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

_INDEX = (
    "SELECT indexname FROM pg_indexes WHERE tablename = 'projects_tasks' "
    "AND indexname = 'ix_projects_tasks_open_due_date'"
)
_TABLE = "SELECT to_regclass('projects_task_reminders') IS NOT NULL"


async def _insert_task(
    session: AsyncSession, *, project_id: UUID, org_id: UUID, owner_id: UUID, number: int
) -> UUID:
    task_id = generate_id()
    await session.execute(
        text(
            "INSERT INTO projects_tasks (id, project_id, organization_id, owner_id, title, "
            "number, due_date, created_at) "
            "VALUES (:id, :project, :org, :owner, 'Task', :number, '2026-01-01', now())"
        ),
        {"id": task_id, "project": project_id, "org": org_id, "owner": owner_id, "number": number},
    )
    return task_id


async def _insert_notification(
    session: AsyncSession,
    *,
    org_id: UUID,
    user_id: UUID,
    task_id: UUID,
    notification_type: str,
    created_at: datetime,
) -> None:
    await session.execute(
        text(
            "INSERT INTO notifications (id, organization_id, user_id, notification_type, title, "
            "source_urn, created_at) VALUES (:id, :org, :user, :type, 'Reminder', :urn, :created)"
        ),
        {
            "id": generate_id(),
            "org": org_id,
            "user": user_id,
            "type": notification_type,
            "urn": f"urn:uniffy:content:TASK:{task_id}",
            "created": created_at,
        },
    )


async def test_tasks_reminded_today_are_recorded_and_the_index_follows_the_revision(
    scratch_database: str,
) -> None:
    await _provision_to(scratch_database, "139")
    now = datetime.now(UTC)
    engine = create_async_engine(get_database_url())
    try:
        async with AsyncSession(engine, expire_on_commit=False) as session:
            user_id = await _insert_user(session, username="reminded", email="reminded@example.test")
            await session.flush()
            org_id = await _insert_organization(session, name="Due", slug="due")
            project_id = generate_id()
            await session.execute(
                text(
                    "INSERT INTO projects_projects (id, organization_id, owner_id, name, slug, "
                    "created_at) VALUES (:id, :org, :owner, 'Due', 'due', now())"
                ),
                {"id": project_id, "org": org_id, "owner": user_id},
            )
            task = {"project_id": project_id, "org_id": org_id, "owner_id": user_id}
            today = await _insert_task(session, **task, number=1)
            yesterday = await _insert_task(session, **task, number=2)
            assigned = await _insert_task(session, **task, number=3)
            for task_id, kind, created_at in (
                (today, "TASK_OVERDUE", now),
                (today, "TASK_OVERDUE", now),
                (yesterday, "TASK_OVERDUE", now - timedelta(days=1)),
                (assigned, "TASK_ASSIGNED", now),
            ):
                await _insert_notification(
                    session,
                    org_id=org_id,
                    user_id=user_id,
                    task_id=task_id,
                    notification_type=kind,
                    created_at=created_at,
                )
            await session.commit()
    finally:
        await engine.dispose()

    await _migrate_to("140")

    assert await _query("SELECT task_id, reminded_on FROM projects_task_reminders") == [
        (today, now.date())
    ]
    assert await _query(_INDEX) == [("ix_projects_tasks_open_due_date",)]

    config = Config(str(ALEMBIC_INI_PATH))
    config.attributes["configure_logger"] = False
    await _run_alembic(config, command.downgrade, "139")
    assert await _query(_TABLE) == [(False,)]
    assert await _query(_INDEX) == []
