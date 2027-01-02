"""Per-minute cron: emit CALENDAR_REMINDER notifications for due reminders."""

from datetime import UTC, datetime, timedelta
from typing import Any

from loguru import logger
from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.events import NotificationEvent, emit_notification
from uniffy.core.models.calendar.attendee import EventAttendee
from uniffy.core.models.calendar.event import CalendarEvent
from uniffy.core.models.calendar.reminder import EventReminder
from uniffy.core.models.shared import AttendeeStatus, NotificationType, RecurrencePattern
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import ContentType
from uniffy.domains.scheduling.calendar.occurrences import load_exception_days
from uniffy.domains.scheduling.calendar.recurrence import local_day
from uniffy.domains.scheduling.calendar.reminders import next_reminder_start
from uniffy.domains.scheduling.calendar.series import is_recurring_master
from uniffy.infrastructure.database import open_session

logger = logger.bind(component="scheduling.calendar.jobs.jobs")


def _format_reminder_interval(minutes: int) -> str:
    if minutes < 60:
        return f"in {minutes} minutes"
    if minutes == 60:
        return "in 1 hour"
    if minutes < 1440:
        hours = minutes // 60
        return f"in {hours} hours"
    if minutes == 1440:
        return "tomorrow"
    days = minutes // 1440
    return f"in {days} days"


async def _process_due_reminders(session: AsyncSession) -> int:
    now = datetime.now(UTC)

    # Recurring masters stay eligible past their first start: their pending
    # rows roll forward to later occurrences instead of being marked sent.
    recurring_master = and_(
        CalendarEvent.recurrence_pattern != RecurrencePattern.NONE,
        CalendarEvent.recurrence_id.is_(None),
    )
    stmt = (
        select(EventReminder, CalendarEvent)
        .join(CalendarEvent, EventReminder.event_id == CalendarEvent.id)
        .where(
            and_(
                EventReminder.sent_at.is_(None),
                EventReminder.scheduled_at <= now,
                CalendarEvent.is_deleted == False,  # noqa: E712
                or_(CalendarEvent.start_time > now, recurring_master),
            )
        )
        .order_by(EventReminder.scheduled_at.asc())
        .limit(500)
    )
    result = await session.execute(stmt)
    rows = result.all()

    if not rows:
        return 0

    recurring_ids = [event.id for _, event in rows if is_recurring_master(event)]
    exceptions_by_event = await load_exception_days(session, recurring_ids)

    processed = 0
    for reminder, event in rows:
        attendee_stmt = select(EventAttendee).where(
            and_(
                EventAttendee.event_id == event.id,
                EventAttendee.user_id == reminder.user_id,
            )
        )
        attendee_result = await session.execute(attendee_stmt)
        attendee = attendee_result.scalar_one_or_none()

        if attendee and attendee.status == AttendeeStatus.DECLINED:
            reminder.sent_at = now
            processed += 1
            continue

        recurring = is_recurring_master(event)
        target_start = reminder.scheduled_at + timedelta(minutes=reminder.minutes_before)
        exceptions = exceptions_by_event.get(event.id, set())
        # A recurring row is stale when its target already started (worker
        # downtime) or is gone (a provider took the day out): re-anchor
        # silently rather than reminding about nothing.
        emit = not recurring or (
            target_start > now and local_day(target_start, event.timezone) not in exceptions
        )

        if emit:
            interval_text = _format_reminder_interval(reminder.minutes_before)
            await emit_notification(
                NotificationEvent(
                    notification_type=NotificationType.CALENDAR_REMINDER,
                    organization_id=event.organization_id,
                    # A reminder is fired by the clock, not by a person. Naming the
                    # organizer here made the fan-out drop them as the actor, so the
                    # organizer never received a reminder for their own event.
                    actor_id=None,
                    title=f"{event.title} starts {interval_text}",
                    source_urn=build_content_urn(ContentType.CALENDAR_EVENT, event.id),
                    target_user_ids=[reminder.user_id],
                    metadata=({"channel_id": str(event.channel_id)} if event.channel_id else None),
                )
            )

        if recurring:
            next_start = next_reminder_start(
                event,
                exceptions,
                reminder.minutes_before,
                now,
                after_start=target_start if emit else None,
            )
            if next_start is None:
                reminder.sent_at = now
            else:
                reminder.scheduled_at = next_start - timedelta(minutes=reminder.minutes_before)
        else:
            reminder.sent_at = now
        processed += 1

    await session.commit()
    return processed


async def check_calendar_reminders(ctx: dict[str, Any]) -> dict[str, Any]:
    """ARQ cron tick: emit notifications for due `EventReminder` rows and mark them sent."""
    try:
        async with open_session() as session:
            count = await _process_due_reminders(session)
            if count > 0:
                logger.info(f"Processed {count} calendar reminder(s)")
    except Exception:
        logger.exception("Error checking calendar reminders")
