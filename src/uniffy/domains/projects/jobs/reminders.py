"""Due date reminders: each open, assigned task reminds its assignees at most once per day."""

from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from uuid import UUID

from loguru import logger
from sqlalchemy import Date, exists, false, literal, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.events import NotificationEvent, emit_notification
from uniffy.core.events.bus import stage_notification_events
from uniffy.core.models.projects.task import Task
from uniffy.core.models.projects.task_reminder import TaskReminder
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import ContentType, NotificationType

logger = logger.bind(component="projects.jobs.reminders")

REMINDER_BATCH_SIZE = 500
# Overdue reminders thin out and then stop, so abandoned work does not send mail forever.
OVERDUE_REMINDER_DAYS = (1, 3, 7, 14, 21, 28)


@dataclass(slots=True)
class ReminderBatch:
    claimed: int = 0
    event_ids: list[UUID] = field(default_factory=list)


async def stage_due_task_reminders(session: AsyncSession, now: datetime) -> ReminderBatch:
    """Claim up to one batch of tasks for today and stage their notices; the caller commits."""
    today = now.date()
    due = Task.due_date
    candidates = (
        select(Task.id, Task.organization_id, literal(today, Date))
        .where(
            # Literal predicates, so every plan can use the partial open due date index.
            Task.completed_at.is_(None),
            Task.is_deleted == false(),
            due.is_not(None),
            due.in_(_reminding_due_dates(today)),
            Task.assignee_ids[0].is_not(None),
            ~exists().where(TaskReminder.task_id == Task.id, TaskReminder.reminded_on >= today),
        )
        # Due soon first: the most actionable notices go out before long overdue ones.
        .order_by(due.desc(), Task.id.desc())
        .limit(REMINDER_BATCH_SIZE)
    )
    # The claim commits with the outbox rows, so a task reminds once per day even when no
    # assignee can receive it, and a concurrent run waits on the row and then skips it.
    claim = pg_insert(TaskReminder).from_select(
        ["task_id", "organization_id", "reminded_on"], candidates
    )
    claimed = (
        claim
        .on_conflict_do_update(
            index_elements=[TaskReminder.task_id],
            set_={"reminded_on": claim.excluded.reminded_on},
            where=TaskReminder.reminded_on < claim.excluded.reminded_on,
        )
        .returning(TaskReminder.task_id)
        .cte("claimed")
    )
    rows = (
        await session.execute(
            select(Task.id, Task.organization_id, Task.title, Task.due_date, Task.assignee_ids)
            .join(claimed, claimed.c.task_id == Task.id)
            .order_by(Task.due_date.desc(), Task.id.desc())
        )
    ).all()

    batch = ReminderBatch(claimed=len(rows))
    with stage_notification_events(session) as staged:
        for task_id, organization_id, title, due_date, assignee_ids in rows:
            recipients = _assignees(task_id, assignee_ids)
            if not recipients:
                continue
            notification_type, label = _reminder_kind(due_date, today)
            await emit_notification(
                NotificationEvent(
                    notification_type=notification_type,
                    organization_id=organization_id,
                    # A reminder has no human actor; the owner must not be filtered out as one.
                    actor_id=None,
                    title=f"{label}: {title}",
                    source_urn=build_content_urn(ContentType.TASK, task_id),
                    target_user_ids=recipients,
                )
            )
    batch.event_ids = list(staged)
    return batch


def _reminding_due_dates(today: date) -> list[str]:
    """Exact due dates, so a run never reads the overdue work that no longer reminds."""
    upcoming = (today + timedelta(days=1), today)
    overdue = (today - timedelta(days=days) for days in OVERDUE_REMINDER_DAYS)
    return [day.isoformat() for day in (*upcoming, *overdue)]


def _reminder_kind(due_date: str, today: date) -> tuple[NotificationType, str]:
    today_key = today.isoformat()
    if due_date < today_key:
        return NotificationType.TASK_OVERDUE, "Overdue"
    if due_date == today_key:
        return NotificationType.TASK_DUE_SOON, "Due today"
    return NotificationType.TASK_DUE_SOON, "Due tomorrow"


def _assignees(task_id: UUID, assignee_ids: list[str] | None) -> list[UUID]:
    # One malformed entry must not fail the batch: its claims would roll back and the same
    # batch would fail again every minute, holding back every other task's reminder.
    recipients: list[UUID] = []
    for value in assignee_ids or ():
        try:
            recipients.append(UUID(str(value)))
        except ValueError:
            logger.warning("Skipping a malformed task assignee", task_id=str(task_id))
    return recipients
