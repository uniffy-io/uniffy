"""What a part of a series takes along when it goes its own way."""

from collections.abc import Mapping
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.calendar.attendee import EventAttendee
from uniffy.core.models.calendar.event import CalendarEvent

# What a part of a series shares with it until somebody edits that part.
_SHARED_FIELDS = (
    "organization_id",
    "organizer_id",
    "calendar_id",
    "category_id",
    "title",
    "is_all_day",
    "guest_list_hidden",
    "timezone",
    "location",
    "meeting_url",
    "channel_id",
    "channel_auto_created",
    "access_mode",
    "baseline_role",
    "is_focus_time",
    "status",
    "visibility",
    "transparency",
    "is_out_of_office",
    "linked_resources",
    "reminders",
)
# What somebody can have changed on one day alone.
_EDITED_ON_A_DAY = (
    "title",
    "description",
    "start_time",
    "end_time",
    "is_all_day",
    "timezone",
    "location",
    "meeting_url",
    "channel_id",
    "channel_auto_created",
    "category_id",
    "is_focus_time",
    "reminders",
    "status",
)


def part_of(master: CalendarEvent, updates: Mapping[str, object], **own: object) -> CalendarEvent:
    event = CalendarEvent(**{name: getattr(master, name) for name in _SHARED_FIELDS}, **own)
    for name, value in updates.items():
        if value is not None and hasattr(event, name):
            setattr(event, name, value)
    return event


def keep_day(event: CalendarEvent, day: CalendarEvent, updates: Mapping[str, object]) -> None:
    """``event`` goes on as ``day`` alone, apart from what ``updates`` say."""
    for name in _EDITED_ON_A_DAY:
        if updates.get(name) is None:
            setattr(event, name, getattr(day, name))


async def stage_guests(session: AsyncSession, source_id: UUID, target_id: UUID) -> None:
    """Invite the guests of ``source_id`` to ``target_id`` with the answers they gave there."""
    rows = await session.scalars(
        select(EventAttendee).where(EventAttendee.event_id.in_((source_id, target_id)))
    )
    invitations = rows.all()
    invited = {row.user_id: row for row in invitations if row.event_id == target_id}
    for row in invitations:
        if row.event_id != source_id:
            continue
        held = invited.get(row.user_id)
        if held is None:
            held = invited[row.user_id] = EventAttendee(
                event_id=target_id,
                user_id=row.user_id,
                invited_via_group_id=row.invited_via_group_id,
            )
            session.add(held)
        held.status, held.role, held.responded_at = row.status, row.role, row.responded_at
    await session.flush()


async def guests_of(session: AsyncSession, event_id: UUID) -> list[EventAttendee]:
    rows = await session.scalars(select(EventAttendee).where(EventAttendee.event_id == event_id))
    return list(rows.all())
