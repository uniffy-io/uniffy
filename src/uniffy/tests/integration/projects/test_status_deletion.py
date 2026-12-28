"""Deleting a status moves its tasks in the same transaction, and keeps what completing means."""

from datetime import UTC, datetime

import pytest
from sqlalchemy import select

from uniffy.core.errors import NotFoundError, PermissionDeniedError, ValidationError
from uniffy.core.models.projects.activity import TaskActivity, TaskActivityAction
from uniffy.core.models.projects.field_definition import FieldDefinition
from uniffy.core.models.projects.task import Task
from uniffy.domains.projects.fields.status_deletion import StatusDeletionOperations
from uniffy.domains.projects.recurrence import serialize_recurrence_config
from uniffy.infrastructure.database import open_session

pytestmark = pytest.mark.asyncio(loop_scope="session")

REVIEW, TODO, DONE = "status_review", "status_todo", "status_done"


async def _delete(project, status_id: str, move_to: str | None = None, *, user_id=None):
    async with open_session() as session:
        return await StatusDeletionOperations(session, project.indexer, project.buffer).delete(
            user_id or project.owner_id,
            project.organization_id,
            project.project_id,
            status_id,
            move_to=move_to,
        )


async def _options(project) -> list[str]:
    async with open_session() as reader:
        config = await reader.scalar(
            select(FieldDefinition.config).where(
                FieldDefinition.project_id == project.project_id,
                FieldDefinition.id == "field_status",
            )
        )
    return [option["id"] for option in config["options"]]


async def _tasks(project) -> list[Task]:
    async with open_session() as reader:
        rows = await reader.scalars(
            select(Task).where(Task.project_id == project.project_id).order_by(Task.number)
        )
        return list(rows)


async def _statuses(project) -> dict[str, str]:
    return {task.title: task.status for task in await _tasks(project)}


async def test_tasks_move_and_their_history_says_so(session, project) -> None:
    moved = await project.create("Moved", status=REVIEW)
    await project.create("Elsewhere", status=TODO)

    deletion = await _delete(project, REVIEW, TODO)

    assert deletion.moved_task_count == 1
    assert REVIEW not in await _options(project)
    assert await _statuses(project) == {"Moved": TODO, "Elsewhere": TODO}
    entries = (
        await session.execute(
            select(TaskActivity.actor_id, TaskActivity.previous_value, TaskActivity.new_value).where(
                TaskActivity.task_id == moved,
                TaskActivity.action == TaskActivityAction.STATUS_CHANGED,
            )
        )
    ).all()
    assert entries == [(project.owner_id, REVIEW, TODO)]


async def test_a_status_in_use_needs_somewhere_to_send_its_tasks(project) -> None:
    await project.create("Stuck", status=REVIEW)

    for target in (None, "status_gone", REVIEW):
        with pytest.raises(ValidationError):
            await _delete(project, REVIEW, target)

    assert REVIEW in await _options(project)
    assert (await _statuses(project))["Stuck"] == REVIEW


async def test_an_unused_status_needs_no_target_and_ignores_the_trash(project) -> None:
    trashed = await project.create("Trashed", status=REVIEW)
    await project.delete(trashed)

    deletion = await _delete(project, REVIEW)

    assert deletion.moved_task_count == 0
    assert REVIEW not in await _options(project)


async def test_the_three_required_statuses_stay(project) -> None:
    for required in (TODO, "status_in_progress", DONE):
        with pytest.raises(ValidationError, match="keeps one"):
            await _delete(project, required, REVIEW)
    with pytest.raises(NotFoundError):
        await _delete(project, "status_unknown", TODO)


async def test_only_someone_who_manages_the_project_may_delete_a_status(access, project) -> None:
    await project.create("Kept", status=REVIEW)

    for user_id in (access.peer_id, access.admin_id, access.owner_id):
        with pytest.raises(PermissionDeniedError):
            await _delete(project, REVIEW, TODO, user_id=user_id)

    assert (await _statuses(project))["Kept"] == REVIEW


async def test_moving_to_the_completed_status_completes_the_work(project) -> None:
    parent = await project.create("Parent")
    weekly = serialize_recurrence_config({"pattern": "weekly", "interval": 1})
    await project.create(
        "Weekly", status=REVIEW, parent_id=parent, recurrence_rule=weekly, due_date="2026-01-05"
    )
    open_parent = await project.create("Open parent")
    await project.create("One", status=REVIEW, parent_id=open_parent)
    await project.create("Two", status=TODO, parent_id=open_parent)

    await _delete(project, REVIEW, DONE)

    rows = await _tasks(project)
    weekly_tasks = [task for task in rows if task.title == "Weekly"]
    by_title = {task.title: task for task in rows}
    assert [task.status for task in weekly_tasks] == [DONE, TODO]
    assert weekly_tasks[1].due_date == "2026-01-12"
    assert by_title["One"].completed_at is not None
    assert by_title["Parent"].status == DONE and by_title["Parent"].completed_at is not None
    assert by_title["Open parent"].status == TODO and by_title["Open parent"].completed_at is None


async def test_a_blocked_task_stops_a_move_to_the_completed_status(project) -> None:
    blocker = await project.create("Blocker", status=TODO)
    moving = await project.create("Moving blocker", status=REVIEW)
    await project.create("Blocked", status=REVIEW, blocked_by_task_ids=[str(blocker), str(moving)])

    with pytest.raises(ValidationError, match=r"#3 Blocked$"):
        await _delete(project, REVIEW, DONE)

    assert REVIEW in await _options(project)
    assert (await _statuses(project))["Blocked"] == REVIEW

    async with open_session() as writer:
        task = await writer.get(Task, blocker)
        task.completed_at = datetime.now(UTC)
        await writer.commit()
    assert (await _delete(project, REVIEW, DONE)).moved_task_count == 2
