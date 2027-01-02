"""Resolve occurrence identities without materializing calendar rows."""

import copy
from collections.abc import Collection, Iterable, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from uuid import UUID

from sqlalchemy import ColumnElement, or_, select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.calendar.event import CalendarEvent
from uniffy.core.models.calendar.exception import RecurrenceException
from uniffy.domains.scheduling.calendar.recurrence import (
    OCCURRENCE_ID_SEPARATOR,
    expand_recurrence,
)
from uniffy.domains.scheduling.calendar.series import Series, is_recurring_master, seen_series


@dataclass(frozen=True)
class OccurrenceReference:
    event_id: UUID
    occurrence_date: date

    @property
    def id(self) -> str:
        return f"{self.event_id}{OCCURRENCE_ID_SEPARATOR}{self.occurrence_date.isoformat()}"


def parse_occurrence_reference(value: str) -> OccurrenceReference | None:
    parts = value.split(OCCURRENCE_ID_SEPARATOR)
    if len(parts) != 2:
        return None
    try:
        event_id = UUID(parts[0])
        occurrence_date = date.fromisoformat(parts[1])
    except ValueError:
        return None
    if str(event_id) != parts[0] or occurrence_date.isoformat() != parts[1]:
        return None
    return OccurrenceReference(event_id, occurrence_date)


@dataclass(frozen=True)
class OccurrenceTarget:
    event_id: UUID
    start_time: datetime | None = None
    end_time: datetime | None = None


async def load_occurrence_targets(
    session: AsyncSession,
    organization_id: UUID,
    references: list[OccurrenceReference],
) -> dict[OccurrenceReference, OccurrenceTarget | None]:
    """Callers authorize masters first and independently authorize returned override IDs."""
    if not references:
        return {}
    if len(references) > 100:
        raise ValueError("Maximum 100 occurrence references allowed")
    rows = await session.execute(
        select(CalendarEvent).where(
            CalendarEvent.organization_id == organization_id,
            CalendarEvent.id.in_({ref.event_id for ref in references}),
            CalendarEvent.is_deleted == False,  # noqa: E712
        )
    )
    events = {event.id: event for event in rows.scalars().all()}
    rows = await session.execute(
        select(RecurrenceException).where(
            tuple_(RecurrenceException.event_id, RecurrenceException.original_date).in_([
                (ref.event_id, ref.occurrence_date) for ref in references if ref.event_id in events
            ]),
        )
    )
    exceptions = {
        (exception.event_id, exception.original_date): exception
        for exception in rows.scalars().all()
    }
    targets: dict[OccurrenceReference, OccurrenceTarget | None] = {}
    for ref in references:
        event = events.get(ref.event_id)
        exception = exceptions.get((ref.event_id, ref.occurrence_date))
        if event is None:
            targets[ref] = None
        elif exception is not None and exception.override_event_id is not None:
            # Feeds, imports and provider sync also set is_cancelled on a date they moved.
            targets[ref] = OccurrenceTarget(exception.override_event_id)
        elif exception is not None and exception.is_cancelled:
            targets[ref] = None
        else:
            targets[ref] = _expand_target(event, ref)
    return targets


def _expand_target(event: CalendarEvent, ref: OccurrenceReference) -> OccurrenceTarget | None:
    day = datetime.combine(ref.occurrence_date, datetime.min.time(), UTC)
    occurrences = expand_recurrence(
        start_time=event.start_time,
        end_time=event.end_time,
        recurrence_pattern=event.recurrence_pattern,
        recurrence_config=event.recurrence_config,
        range_start=day - timedelta(days=1),
        range_end=day + timedelta(days=2),
        timezone=event.timezone,
    )
    for occurrence in occurrences:
        if occurrence.occurrence_date == ref.occurrence_date:
            return OccurrenceTarget(event.id, occurrence.start_time, occurrence.end_time)
    return None


async def load_exception_days(
    session: AsyncSession, event_ids: Collection[UUID]
) -> dict[UUID, set[date]]:
    """Days of each series that were cancelled or have a row of their own."""
    if not event_ids:
        return {}
    rows = await session.execute(
        select(RecurrenceException.event_id, RecurrenceException.original_date).where(
            RecurrenceException.event_id.in_(event_ids)
        )
    )
    return _by_event(rows.all())


async def load_exception_days_in_range(
    session: AsyncSession,
    masters: Collection[CalendarEvent],
    range_start: datetime,
    range_end: datetime,
) -> dict[UUID, set[date]]:
    """The exceptions an expansion of the range can skip, and the first day of each series.

    The expansion widens its date window by a day each side. A first day that is gone moves the
    start people see, whatever the range.
    """
    if not masters:
        return {}
    rows = await session.execute(
        select(RecurrenceException.event_id, RecurrenceException.original_date).where(
            RecurrenceException.event_id.in_([event.id for event in masters]),
            or_(
                RecurrenceException.original_date.between(
                    range_start.date() - timedelta(days=1), range_end.date() + timedelta(days=1)
                ),
                _first_days_of(masters),
            ),
        )
    )
    return _by_event(rows.all())


def _first_days_of(masters: Collection[CalendarEvent]) -> ColumnElement[bool]:
    return tuple_(RecurrenceException.event_id, RecurrenceException.original_date).in_([
        (event.id, Series.of(event).first_day) for event in masters
    ])


def _by_event(rows: Iterable[tuple[UUID, date]]) -> dict[UUID, set[date]]:
    by_event: dict[UUID, set[date]] = {}
    for event_id, day in rows:
        by_event.setdefault(event_id, set()).add(day)
    return by_event


async def load_seen_series(
    session: AsyncSession, masters: Collection[CalendarEvent]
) -> dict[UUID, Series]:
    """Where people see a series start, for every one of ``masters`` whose first day is gone."""
    if not masters:
        return {}
    gone = set(
        (
            await session.execute(
                select(RecurrenceException.event_id).where(_first_days_of(masters))
            )
        ).scalars()
    )
    days = await load_exception_days(session, gone)
    return {
        event.id: seen_series(Series.of(event), days[event.id])
        for event in masters
        if event.id in gone
    }


async def as_seen(session: AsyncSession, events: Sequence[CalendarEvent]) -> list[CalendarEvent]:
    """A series whose first day is gone is answered as its next day, which is one that opens."""
    seen = await load_seen_series(session, [event for event in events if is_recurring_master(event)])
    return [
        project_day(event, seen[event.id].first_day, seen[event.id]) if event.id in seen else event
        for event in events
    ]


def project_day(event: CalendarEvent, day: date, seen: Series) -> CalendarEvent:
    """One day of the series as an event. The first one is the series row itself."""
    if day == Series.of(event).first_day:
        return event
    occurrence = copy.copy(event)
    occurrence.id = OccurrenceReference(event.id, day).id  # type: ignore[assignment]
    occurrence.start_time, occurrence.end_time = seen.span_on(day)
    occurrence.recurrence_config = seen.config
    occurrence._occurrence_date = day.isoformat()  # type: ignore[attr-defined]
    return occurrence
