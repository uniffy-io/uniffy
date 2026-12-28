"""Removing a status option together with the tasks that use it."""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID

from loguru import logger
from sqlalchemy import Row, any_, exists, func, insert, literal, select, update
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased
from sqlalchemy.orm.attributes import flag_modified

from uniffy.core.auth.acting_agent import current_acting_agent
from uniffy.core.errors import NotFoundError, ValidationError
from uniffy.core.models.projects.activity import TaskActivity
from uniffy.core.models.projects.field_definition import FieldDefinition, SystemProjectFieldId
from uniffy.core.models.projects.task import Task
from uniffy.core.realtime.buffer import UpdateBuffer
from uniffy.core.search import SearchIndexer
from uniffy.domains.projects.changes import one_change_event, tasks_changed
from uniffy.domains.projects.projects import ProjectOperations
from uniffy.domains.projects.status_colors import assign_status_colors
from uniffy.domains.projects.statuses import (
    REQUIRED_SEMANTICS,
    TaskStatusSemantics,
    ensure_removed_statuses_unused,
    parse_task_status_semantics,
)
from uniffy.domains.projects.tasks.activity import FIELD_ACTIONS
from uniffy.domains.projects.tasks.content import TaskContentOperations
from uniffy.domains.projects.tasks.expressions import has_open_blocker
from uniffy.domains.projects.tasks.recurrence import spawn_next_recurring_instance

logger = logger.bind(component="projects.fields.status_deletion")

_NAMED_BLOCKED_TASKS = 5


@dataclass(frozen=True, slots=True)
class StatusDeletion:
    field: FieldDefinition
    moved_task_count: int


class StatusDeletionOperations:
    def __init__(
        self, session: AsyncSession, search_indexer: SearchIndexer, buffer: UpdateBuffer
    ) -> None:
        self.session = session
        self.search_indexer = search_indexer
        self.buffer = buffer

    async def delete(
        self,
        user_id: UUID,
        organization_id: UUID,
        project_id: UUID,
        status_id: str,
        move_to: str | None = None,
    ) -> StatusDeletion:
        """Requires manage. The option and its tasks change in one transaction, so no reader sees a
        task in a status the project no longer has.

        The move is the project being reorganized, not work being done: it goes into each task's
        history but notifies no one.
        """
        await ProjectOperations(self.session).get_for_manage(user_id, organization_id, project_id)
        field = await self._locked_status_field(project_id)
        remaining = self._config_without(field, status_id)
        semantics = parse_task_status_semantics(remaining)

        moved: Sequence[Row] = ()
        if move_to:
            if move_to not in {option.get("id") for option in remaining["options"]}:
                raise ValidationError(
                    "move_to_status_id", "Choose another status of this project for the tasks"
                )
            moved = await self._stage_move(
                user_id, organization_id, project_id, status_id, move_to, semantics
            )
        else:
            await ensure_removed_statuses_unused(self.session, project_id, field.config, remaining)

        field.config = assign_status_colors(remaining)
        flag_modified(field, "config")
        field.updated_at = datetime.now(UTC)
        await self.session.commit()

        async with one_change_event():
            if moved:
                await tasks_changed(organization_id, project_id)
            if move_to and semantics.is_completed(move_to):
                repeating = [row.id for row in moved if row.recurrence_rule]
                await self._continue_series(user_id, organization_id, repeating, semantics)
        await self.session.refresh(field)
        return StatusDeletion(field, len(moved))

    async def _locked_status_field(self, project_id: UUID) -> FieldDefinition:
        # Two people editing statuses at once each write the whole option list.
        field = await self.session.scalar(
            select(FieldDefinition)
            .where(
                FieldDefinition.project_id == project_id,
                FieldDefinition.id == SystemProjectFieldId.STATUS,
            )
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if field is None:
            raise ValidationError("status", "The project status field is missing")
        return field

    def _config_without(self, field: FieldDefinition, status_id: str) -> dict:
        config = field.config or {}
        options = [option for option in config.get("options") or [] if isinstance(option, dict)]
        if status_id not in {option.get("id") for option in options}:
            raise NotFoundError("Status", status_id)
        if parse_task_status_semantics(config).semantic_for(status_id) in REQUIRED_SEMANTICS:
            raise ValidationError(
                "status_id",
                "A project keeps one to do, one in progress and one completed status",
            )
        return {**config, "options": [dict(o) for o in options if o.get("id") != status_id]}

    async def _stage_move(
        self,
        user_id: UUID,
        organization_id: UUID,
        project_id: UUID,
        status_id: str,
        move_to: str,
        semantics: TaskStatusSemantics,
    ) -> Sequence[Row]:
        leaving = (
            Task.project_id == project_id,
            Task.organization_id == organization_id,
            Task.is_deleted.is_(False),
            Task.status == status_id,
        )
        completes = semantics.is_completed(move_to)
        if completes:
            await self._require_unblocked(project_id, status_id, leaving)
        now = datetime.now(UTC)
        moved = (
            await self.session.execute(
                update(Task)
                .where(*leaving)
                .values(
                    status=move_to,
                    completed_at=func.coalesce(Task.completed_at, now) if completes else None,
                    version=Task.version + 1,
                    updated_at=now,
                )
                .returning(Task.id, Task.parent_id, Task.recurrence_rule)
                .execution_options(synchronize_session=False)
            )
        ).all()
        await self._record(user_id, {row.id: status_id for row in moved}, move_to, now)
        if completes:
            parents = list({row.parent_id for row in moved if row.parent_id is not None})
            await self._complete_parents(user_id, organization_id, parents, move_to, now)
        return moved

    async def _require_unblocked(self, project_id: UUID, status_id: str, leaving: tuple) -> None:
        blocked = (
            await self.session.execute(
                select(Task.number, Task.title, func.count().over().label("total"))
                # Blockers that move along are completed by the same move.
                .where(*leaving, has_open_blocker(project_id, except_status=status_id))
                .order_by(Task.number)
                .limit(_NAMED_BLOCKED_TASKS)
            )
        ).all()
        if not blocked:
            return
        names = ", ".join(f"#{row.number} {row.title}" for row in blocked)
        more = blocked[0].total - len(blocked)
        raise ValidationError(
            "move_to_status_id",
            f"These tasks wait for unfinished tasks and cannot be completed: {names}"
            + (f" and {more} more" if more else ""),
        )

    async def _complete_parents(
        self,
        user_id: UUID,
        organization_id: UUID,
        parent_ids: list[UUID],
        status: str,
        now: datetime,
    ) -> None:
        """A parent completes with its last open subtask, as it does when that one moves alone."""
        if not parent_ids:
            return
        subtask = aliased(Task)
        completed = (
            await self.session.execute(
                select(Task.id, Task.status)
                .where(
                    Task.id == any_(literal(parent_ids, ARRAY(PG_UUID(as_uuid=True)))),
                    Task.organization_id == organization_id,
                    Task.is_deleted.is_(False),
                    Task.completed_at.is_(None),
                    ~exists().where(
                        subtask.parent_id == Task.id,
                        subtask.is_deleted.is_(False),
                        subtask.completed_at.is_(None),
                    ),
                )
                .with_for_update()
            )
        ).all()
        if not completed:
            return
        previous = {row.id: row.status for row in completed}
        await self.session.execute(
            update(Task)
            .where(Task.id == any_(literal(list(previous), ARRAY(PG_UUID(as_uuid=True)))))
            .values(status=status, completed_at=now, version=Task.version + 1, updated_at=now)
            .execution_options(synchronize_session=False)
        )
        await self._record(user_id, previous, status, now)

    async def _record(
        self, user_id: UUID, previous: dict[UUID, str], status: str, now: datetime
    ) -> None:
        if not previous:
            return
        action, field_id = FIELD_ACTIONS["status"]
        await self.session.execute(
            insert(TaskActivity),
            [
                {
                    "task_id": task_id,
                    "actor_id": user_id,
                    "agent_id": current_acting_agent(),
                    "action": action,
                    "field_id": field_id,
                    "previous_value": before,
                    "new_value": status,
                    "timestamp": now,
                }
                for task_id, before in previous.items()
            ],
        )

    async def _continue_series(
        self,
        user_id: UUID,
        organization_id: UUID,
        task_ids: list[UUID],
        semantics: TaskStatusSemantics,
    ) -> None:
        """Completing a recurring task creates the next one, whichever way it was completed."""
        content = TaskContentOperations(self.session, search_indexer=self.search_indexer)
        for task_id in task_ids:
            try:
                task = await self.session.get(Task, task_id, populate_existing=True)
                if task is None:
                    continue
                await spawn_next_recurring_instance(
                    self.session,
                    content._index_for_search,
                    task,
                    organization_id,
                    semantics,
                    actor_id=user_id,
                    buffer=self.buffer,
                )
            except Exception:
                # The status is gone and its tasks have moved; one series must not hide that.
                await self.session.rollback()
                logger.opt(exception=True).warning(
                    "Recurring task moved without its next instance", task_id=str(task_id)
                )
