"""Task update and deletion workflows."""

from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID

from loguru import logger
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.audit import write_audit_event
from uniffy.core.audit.actions import Action
from uniffy.core.content.mentions import publish_mention_state
from uniffy.core.errors import ValidationError
from uniffy.core.events.realtime import publish_content_changed
from uniffy.core.models.audit.event import AuditResourceType
from uniffy.core.models.projects.activity import TaskActivity
from uniffy.core.models.projects.field_definition import (
    TaskStatusSemantic,
)
from uniffy.core.models.projects.task import Task
from uniffy.core.realtime.buffer import UpdateBuffer
from uniffy.core.realtime.lifecycle import stage_hard_delete
from uniffy.core.realtime.live import AfterCommit, TextMerge, stage_text_merge
from uniffy.core.realtime.publisher import publish_content_replace, publish_perm_change
from uniffy.core.realtime.storage import lock_document
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import (
    ContentType,
)
from uniffy.domains.files.attachments.inline import stage_inline_reconciliation
from uniffy.domains.files.attachments.purge import purge_attachments_for_content
from uniffy.domains.projects import queries
from uniffy.domains.projects.changes import tasks_changed
from uniffy.domains.projects.statuses import (
    load_task_status_semantics,
)
from uniffy.domains.projects.tasks.activity import FIELD_ACTIONS, TaskActivityRecorder
from uniffy.domains.projects.tasks.content import TaskContentOperations
from uniffy.domains.projects.tasks.notifications import TaskNotifications
from uniffy.domains.projects.tasks.recurrence import spawn_next_recurring_instance
from uniffy.domains.projects.tasks.validation import TaskValidator
from uniffy.domains.projects.time.cleanup import (
    stage_delete_for_tasks as stage_delete_time_records,
)
from uniffy.domains.projects.watchers.operations import WatcherOperations
from uniffy.domains.search.rename import propagate_rename
from uniffy.domains.tags.operations import StagedTagRemoval, TagOperations

logger = logger.bind(component="projects.tasks.mutations")


@dataclass(frozen=True)
class StagedTaskDelete:
    task_id: UUID
    organization_id: UUID
    project_id: UUID
    retire: AfterCommit
    tags: StagedTagRemoval | None


class TaskMutationOperations:
    def __init__(
        self,
        session: AsyncSession,
        content: TaskContentOperations,
        buffer: UpdateBuffer,
    ) -> None:
        self.session = session
        self.content = content
        self.buffer = buffer

    async def update(
        self,
        user_id: UUID,
        organization_id: UUID,
        task_id: UUID,
        base_description: str | None = None,
        **kwargs,
    ) -> tuple[Task, Task | None]:
        await lock_document(self.session, (ContentType.TASK, task_id), organization_id)
        task = await self.content.get_for_edit(user_id, organization_id, task_id)
        await self.session.refresh(task)

        tag_ids = kwargs.pop("tag_ids", None)
        status_semantics = await load_task_status_semantics(self.session, task.project_id)
        old_status_completed = status_semantics.is_completed(task.status)
        proposed_status = kwargs.get("status", task.status)
        new_status_completed = status_semantics.is_completed(proposed_status)

        if "status" in kwargs and kwargs["status"] != task.status:  # noqa: PLR2004
            unresolved = await TaskValidator(self.session).blockers_resolved(
                task, new_status_completed
            )
            if unresolved:
                blocker_names = [f"#{b['number']} {b['title']}" for b in unresolved[:5]]
                suffix = f" and {len(unresolved) - 5} more" if len(unresolved) > 5 else ""
                raise ValidationError(
                    "status",
                    "Cannot complete task: blocked by unresolved tasks: "
                    f"{', '.join(blocker_names)}{suffix}",
                )

        if "blocked_by_task_ids" in kwargs and kwargs["blocked_by_task_ids"]:  # noqa: PLR2004
            await TaskValidator(self.session).validate_in_project(
                task.project_id,
                [UUID(str(blocker)) for blocker in kwargs["blocked_by_task_ids"]],
                "blocked_by",
            )
            await TaskValidator(self.session).validate_no_circular_dependency(
                task_id, kwargs["blocked_by_task_ids"]
            )

        if kwargs.get("assignee_ids"):
            proposed = {str(value) for value in kwargs["assignee_ids"]}
            current = set(task.assignee_ids or [])
            await TaskValidator(self.session).validate_assignees(
                organization_id,
                user_id,
                sorted(proposed - current),
                total=len(proposed),
                previous_total=len(current),
            )

        if "parent_id" in kwargs and kwargs["parent_id"] is not None:  # noqa: PLR2004
            proposed_parent = kwargs["parent_id"]
            if isinstance(proposed_parent, str):
                proposed_parent = UUID(proposed_parent)
            if proposed_parent != task.parent_id:
                await TaskValidator(self.session).validate_in_project(
                    task.project_id, [proposed_parent], "parent_id"
                )
                await TaskValidator(self.session).validate_no_circular_parent(
                    task_id, proposed_parent
                )
                kwargs["parent_id"] = proposed_parent

        if kwargs.get("field_values") or kwargs.get("task_type"):
            effective_type = kwargs.get("task_type", task.task_type)
            merged_values = dict(task.field_values or {})
            if kwargs.get("field_values"):
                merged_values.update(kwargs["field_values"])
            await TaskValidator(self.session).validate_field_values(
                task.project_id,
                merged_values,
                task_type=effective_type,
            )

        if base_description is not None and kwargs.get("description") == base_description:
            # An unchanged description is a metadata save; it must not checkpoint live edits.
            del kwargs["description"]
        merge: TextMerge | None = None
        if "description" in kwargs:  # noqa: PLR2004
            # Merged before any row changes, so a retryable live-state failure leaves none behind.
            incoming = kwargs["description"] or ""
            merge = await stage_text_merge(
                self.buffer,
                self.session,
                (ContentType.TASK, task_id),
                organization_id,
                user_id,
                base=base_description,
                stored=task.description or "",
                incoming=incoming,
            )
            if merge.text != incoming:
                kwargs["description"] = merge.text

        old_references = list(task.outgoing_references) if task.outgoing_references else None

        title_changed = "title" in kwargs and kwargs["title"] != task.title  # noqa: PLR2004
        old_status = task.status
        old_due_date = task.due_date
        old_priority = task.priority
        old_assignee_ids = list(task.assignee_ids) if task.assignee_ids else []
        old_title = task.title
        previous_parent_id = task.parent_id
        parent_changed = "parent_id" in kwargs and kwargs.get("parent_id") != task.parent_id  # noqa: PLR2004

        recorder = TaskActivityRecorder(self.session)

        nullable_fields = {
            "start_date",
            "due_date",
            "description",
            "parent_id",
            "recurrence_rule",
            "sprint_id",
            "estimated_minutes",
        }

        for key, value in kwargs.items():
            if not hasattr(task, key):
                continue
            if value is None and key not in nullable_fields:
                continue
            old_value = getattr(task, key)

            if key == "field_values" and isinstance(value, dict):  # noqa: PLR2004
                merged = dict(task.field_values or {})
                merged.update(value)
                setattr(task, key, merged)
                await recorder.custom_fields(task_id, user_id, old_value, value)
                continue

            setattr(task, key, value)
            if old_value == value:
                continue
            if key == "status":  # noqa: PLR2004
                if new_status_completed and not old_status_completed:
                    task.completed_at = datetime.now(UTC)
                elif old_status_completed and not new_status_completed:
                    task.completed_at = None
            if key in FIELD_ACTIONS:
                await recorder.field_change(task_id, user_id, key, old_value, value)
            elif key == "blocked_by_task_ids":  # noqa: PLR2004
                await recorder.blockers(task_id, user_id, old_value, value)

        if merge is not None and merge.contributed:
            await TaskNotifications(self.session).log_description_edit(task_id, user_id)

        if merge is not None:
            task.outgoing_references = queries.extract_urns_from_content(task.description) or None

        task.version += 1
        task.updated_at = datetime.now(UTC)

        if parent_changed:
            await write_audit_event(
                self.session,
                organization_id=organization_id,
                actor_user_id=user_id,
                action=Action.TASK_MOVED,
                resource_type=AuditResourceType.TASK,
                resource_id=task_id,
                details={
                    "previous_parent_id": (str(previous_parent_id) if previous_parent_id else None),
                    "new_parent_id": str(task.parent_id) if task.parent_id else None,
                },
            )

        if "assignee_ids" in kwargs:  # noqa: PLR2004
            newly_assigned = set(task.assignee_ids or []) - set(old_assignee_ids or [])
            if newly_assigned:
                member_ids = await TaskNotifications(self.session).expand_assignees_to_users(
                    task.organization_id, [UUID(uid) for uid in newly_assigned]
                )
                if member_ids:
                    await WatcherOperations(self.session).ensure_watching(
                        member_ids, organization_id, task.id
                    )

        if merge is not None:
            await stage_inline_reconciliation(
                self.session, ContentType.TASK, task_id, organization_id
            )
        await self.session.commit()
        await tasks_changed(organization_id, task.project_id)
        await self.session.refresh(task)
        if merge is not None:
            await merge.after_commit()
            await publish_content_changed(ContentType.TASK, task_id, organization_id)
            await publish_content_replace(ContentType.TASK, task_id)

        await self.content._sync_task_tags(
            actor_id=user_id, task=task, tag_ids=tag_ids, record_activity=True
        )

        await self.content._index_for_search(task)

        await TaskNotifications(self.session).emit_assignment_notifications(
            task, user_id, old_assignee_ids, task.assignee_ids
        )
        await TaskNotifications(self.session).emit_mention_notifications(
            task, user_id, old_references, task.outgoing_references
        )

        changes: list[str] = []
        if "status" in kwargs and kwargs["status"] != old_status:  # noqa: PLR2004
            label = task.status.replace("status_", "").replace("_", " ").title()
            changes.append(f'Status changed to "{label}"')
        if "priority" in kwargs:  # noqa: PLR2004
            label = task.priority.replace("priority_", "").replace("_", " ").title()
            changes.append(f'Priority changed to "{label}"')
        if "assignee_ids" in kwargs:  # noqa: PLR2004
            changes.append("Assignees updated")
        if title_changed:
            changes.append("Title updated")
        if "due_date" in kwargs and task.due_date != old_due_date:  # noqa: PLR2004
            changes.append("Due date updated")
        if changes:
            await TaskNotifications(self.session).emit_watcher_notifications(
                task, user_id, "; ".join(changes)
            )

        if title_changed:
            try:
                task_urn = build_content_urn(ContentType.TASK, task.id)
                await propagate_rename(
                    session=self.session,
                    organization_id=organization_id,
                    target_urn=task_urn,
                    new_label=task.title,
                    buffer=self.buffer,
                )
            except Exception:
                logger.opt(exception=True).warning(
                    "Failed to propagate task rename to mentions", task_id=str(task_id)
                )

        mention_changes: dict[str, str] = {}
        if task.status != old_status:
            mention_changes["status"] = task.status
        if task.title != old_title:
            mention_changes["title"] = task.title
        if task.due_date != old_due_date:
            mention_changes["due_date"] = task.due_date or ""
        if task.priority != old_priority:
            mention_changes["priority"] = task.priority
        current_assignee_ids = list(task.assignee_ids) if task.assignee_ids else []
        if current_assignee_ids != old_assignee_ids:
            mention_changes["assignee_ids"] = ",".join(current_assignee_ids)

        if mention_changes:
            try:
                resolved = await TaskNotifications(self.session).resolve_field_option_labels(
                    task.project_id,
                    task.status,
                    task.priority,
                )
                mention_changes.update(resolved)
                await publish_mention_state(
                    organization_id=organization_id,
                    urn=task.urn,
                    changes=mention_changes,
                )
            except Exception:
                logger.opt(exception=True).warning(
                    "Failed to publish task mention state change", task_id=str(task_id)
                )

        became_completed = new_status_completed and not old_status_completed
        became_incomplete = old_status_completed and not new_status_completed

        if task.parent_id and became_completed:
            parent_counts = await queries.get_subtask_counts(self.session, [task.parent_id])
            p_total, p_done = parent_counts.get(task.parent_id, (0, 0))
            if p_total > 0 and p_total == p_done:
                parent = await self.session.get(Task, task.parent_id)
                if parent and parent.completed_at is None and not parent.is_deleted:
                    old_parent_status = parent.status
                    parent.status = status_semantics.id_for(TaskStatusSemantic.COMPLETED)
                    parent.completed_at = datetime.now(UTC)
                    parent.version += 1
                    parent.updated_at = datetime.now(UTC)
                    await recorder.field_change(
                        parent.id, user_id, "status", old_parent_status, parent.status
                    )
                    await self.session.commit()
                    await self.session.refresh(parent)
        elif task.parent_id and became_incomplete:
            parent = await self.session.get(Task, task.parent_id)
            if parent and parent.completed_at is not None and not parent.is_deleted:
                old_parent_status = parent.status
                parent.status = status_semantics.id_for(TaskStatusSemantic.IN_PROGRESS)
                parent.completed_at = None
                parent.version += 1
                parent.updated_at = datetime.now(UTC)
                await recorder.field_change(
                    parent.id, user_id, "status", old_parent_status, parent.status
                )
                await self.session.commit()
                await self.session.refresh(parent)

        spawned_task: Task | None = None
        if task.recurrence_rule and became_completed:
            spawned_task = await spawn_next_recurring_instance(
                self.session,
                self.content._index_for_search,
                task,
                organization_id,
                status_semantics,
                actor_id=user_id,
                buffer=self.buffer,
            )

        return task, spawned_task

    async def delete(
        self,
        user_id: UUID,
        organization_id: UUID,
        task_id: UUID,
        permanent: bool = False,
    ) -> bool:
        await lock_document(self.session, (ContentType.TASK, task_id), organization_id)
        task = await self.content.get_for_delete(user_id, organization_id, task_id)
        staged = await self.stage_delete(task, actor_id=user_id, permanent=permanent)

        await write_audit_event(
            self.session,
            organization_id=organization_id,
            actor_user_id=user_id,
            action=(Action.TASK_PERMANENTLY_DELETED if permanent else Action.TASK_DELETED),
            resource_type=AuditResourceType.TASK,
            resource_id=task_id,
            details={"title": task.title, "project_id": str(task.project_id)},
        )

        await self.session.commit()
        await self.finish_delete_after_commit(staged)
        return True

    async def stage_delete(self, task: Task, *, actor_id: UUID, permanent: bool) -> StagedTaskDelete:
        """Checks no access: the caller authorizes, holds the task's document lock and audits."""
        task_id, organization_id, project_id = task.id, task.organization_id, task.project_id
        # Tasks have no restore path, so trash removes the live document as well.
        retire = await stage_hard_delete(self.buffer, self.session, (ContentType.TASK, task_id))

        staged_tags = None
        if permanent:
            # Refuses before any other effect while an entry sits in a locked period.
            await stage_delete_time_records(self.session, organization_id, [task_id])
            tag_ops = TagOperations(self.session, self.content.search_indexer)
            staged_tags = await tag_ops.stage_unassign_all_for_urn(
                actor_id=actor_id,
                organization_id=organization_id,
                content_urn=build_content_urn(self.content.content_type, task_id),
            )

            await purge_attachments_for_content(
                self.session,
                self.content.storage,
                self.content.search_indexer,
                organization_id=organization_id,
                content_type=self.content.content_type,
                content_ids=[task_id],
            )

            await self.session.execute(delete(TaskActivity).where(TaskActivity.task_id == task_id))
            await self.session.delete(task)
        else:
            task.is_deleted = True
            task.deleted_at = datetime.now(UTC)
        return StagedTaskDelete(
            task_id=task_id,
            organization_id=organization_id,
            project_id=project_id,
            retire=retire,
            tags=staged_tags,
        )

    async def finish_delete_after_commit(self, staged: StagedTaskDelete) -> None:
        await tasks_changed(staged.organization_id, staged.project_id)
        await staged.retire()
        if staged.tags is not None:
            # The row is gone for good, so a failure here must not leave it searchable.
            try:
                await TagOperations(
                    self.session, self.content.search_indexer
                ).finish_unassign_all_after_commit(staged.tags)
            except Exception:
                logger.opt(exception=True).warning(
                    "Task deleted with stale tag projections", task_id=str(staged.task_id)
                )
        await publish_perm_change(ContentType.TASK, staged.task_id, None, None)
        await self.content.search_indexer.remove(
            build_content_urn(self.content.content_type, staged.task_id), staged.organization_id
        )
