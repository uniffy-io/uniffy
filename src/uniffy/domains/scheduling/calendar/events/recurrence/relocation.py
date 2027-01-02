"""A change of a whole series takes the days along that were cancelled or edited on their own."""

from collections.abc import Mapping, Set
from dataclasses import dataclass, replace
from datetime import UTC, date, datetime
from uuid import UUID

from loguru import logger
from sqlalchemy import select

from uniffy.core.models.calendar.attendee import EventAttendee
from uniffy.core.models.calendar.event import CalendarEvent
from uniffy.core.models.calendar.exception import RecurrenceException
from uniffy.core.realtime.live import load_live_document
from uniffy.core.realtime.storage import lock_document
from uniffy.core.types import AttendeeStatus, ContentType, RecurrencePattern
from uniffy.domains.permissions.continuation import ContentContinuation
from uniffy.domains.scheduling.calendar.connections.outbox import restage_occurrences
from uniffy.domains.scheduling.calendar.events.notifications import (
    publish_event_change,
    publish_event_times,
)
from uniffy.domains.scheduling.calendar.events.recurrence.parts import stage_guests
from uniffy.domains.scheduling.calendar.events.recurrence.withdrawal import (
    WithdrawnOverride,
    finish_withdrawn,
    stage_withdrawn,
)
from uniffy.domains.scheduling.calendar.occurrences import (
    load_exception_days,
    project_day,
)
from uniffy.domains.scheduling.calendar.series import (
    MovedDay,
    Series,
    is_recurring_master,
    moved_days,
    seen_series,
    stored_series,
)
from uniffy.domains.scheduling.rooms.events import EventBookingOperations

logger = logger.bind(component="scheduling.calendar.events.recurrence.relocation")


@dataclass(frozen=True, slots=True)
class StagedDays:
    moved: tuple[CalendarEvent, ...] = ()
    withdrawn: tuple[WithdrawnOverride, ...] = ()


@dataclass(frozen=True, slots=True)
class RulePreview:
    """What another rule would do to the days of a series."""

    # Of the one event that stays when the series stops repeating.
    first_start: datetime
    # Of the edited days that would go.
    removed_starts: tuple[datetime, ...] = ()


@dataclass(frozen=True, slots=True)
class SeriesExceptions:
    """The days of a series that were cancelled, and those that have a row of their own."""

    rows: tuple[RecurrenceException, ...]
    edited: Mapping[date, CalendarEvent]

    @property
    def days(self) -> set[date]:
        return {row.original_date for row in self.rows}

    @property
    def cancelled(self) -> set[date]:
        return self.days - self.edited.keys()

    def since(self, day: date, *, cancelled_only: bool = False) -> SeriesExceptions:
        edited = {at: event for at, event in self.edited.items() if at >= day}
        rows = tuple(
            row
            for row in self.rows
            if row.original_date >= day and not (cancelled_only and row.original_date in edited)
        )
        return SeriesExceptions(rows, {} if cancelled_only else edited)

    def first_day_kept(self, series: Series) -> date:
        """The first day that is not cancelled, edited or not."""
        return seen_series(series, self.cancelled).first_day

    def lost_in(self, moved: Mapping[date, MovedDay]) -> dict[date, CalendarEvent]:
        """The edited days that have no place any more."""
        return {
            day: override
            for day, override in self.edited.items()
            if day not in moved or not moved[day].takes_place
        }


async def load_series_exceptions(events: object, event_id: UUID) -> SeriesExceptions:
    """Read under the document lock of the series."""
    rows = (
        await events.session.scalars(
            select(RecurrenceException)
            .where(RecurrenceException.event_id == event_id)
            .order_by(RecurrenceException.original_date)
            .execution_options(populate_existing=True)
        )
    ).all()
    override_ids = [row.override_event_id for row in rows if row.override_event_id is not None]
    overrides: dict[UUID, CalendarEvent] = {}
    if override_ids:
        found = await events.session.scalars(
            select(CalendarEvent).where(
                CalendarEvent.id.in_(override_ids), CalendarEvent.is_deleted.is_(False)
            )
        )
        overrides = {event.id: event for event in found.all()}
    return SeriesExceptions(
        tuple(rows),
        {
            row.original_date: overrides[row.override_event_id]
            for row in rows
            if row.override_event_id in overrides
        },
    )


class SeriesChange:
    """One edit of a whole series. People read and change it from its first day that takes place;
    the row also counts the days before that one."""

    def __init__(
        self,
        events: object,
        event: CalendarEvent,
        exceptions: SeriesExceptions,
        opened_day: date | None,
    ) -> None:
        self.events = events
        self.event = event
        self.exceptions = exceptions
        self.before = Series.of(event)
        self.seen = seen_series(self.before, exceptions.days)
        self.staged = StagedDays()
        # The day the edit was made on, followed to where it is afterwards.
        self.opened_day = opened_day
        self.access_changed = False
        self.every_day_changed = False

    @classmethod
    async def begin(
        cls, events: object, event: CalendarEvent, opened_day: date | None
    ) -> SeriesChange | None:
        if not is_recurring_master(event):
            return None
        return cls(events, event, await load_series_exceptions(events, event.id), opened_day)

    @property
    def goes_on_as(self) -> CalendarEvent | None:
        """The edited row that stands in for the first day, which is the one left after a stop."""
        return self.exceptions.edited.get(self.exceptions.first_day_kept(self.before))

    async def stage_stop(self, actor_id: UUID) -> CalendarEvent | None:
        """The one day that stays, when somebody edited it."""
        day = self.goes_on_as
        if day is not None:
            self.access_changed = await stage_goes_on_as(
                self.events, day, self.event, actor_id=actor_id
            )
        return day

    def open(self) -> None:
        """Put the times and the rule on the row that the edit was read from."""
        self.event.start_time = self.seen.start_time
        self.event.end_time = self.seen.end_time
        self.event.recurrence_config = self.seen.config

    async def settle(self, *, actor_id: UUID, rule_edited: bool) -> None:
        """Turn the edited row into the stored one and take the exceptions along."""
        after, moved = self._planned(Series.of(self.event), rule_edited=rule_edited)
        self.event.start_time = after.start_time
        self.event.end_time = after.end_time
        self.event.recurrence_config = after.config
        if after == self.before:
            return
        if self.opened_day in moved:
            self.opened_day = moved[self.opened_day].day
        self.staged = await stage_days(
            self.events,
            self.exceptions,
            moved,
            source=self.event,
            target=self.event,
            before=self.before,
            after=after,
            actor_id=actor_id,
            goes_on_as=self.goes_on_as if after.pattern == RecurrencePattern.NONE else None,
        )

    def _planned(self, edited: Series, *, rule_edited: bool) -> tuple[Series, dict[date, MovedDay]]:
        """The series as its row keeps it after the edit, and where its exceptions go."""
        if edited.pattern == RecurrencePattern.NONE:
            return edited, {}
        kept = self.before
        if rule_edited:
            # Another rule could name a day before the first one people see.
            kept = self.before.starting_on(self.exceptions.first_day_kept(self.before))
        after = stored_series(kept, self.seen, edited, rule_edited=rule_edited)
        if after == kept:
            return self.before, {day: MovedDay(day, True) for day in self.exceptions.days}
        since = kept.first_day
        days = self.exceptions.days | ({self.opened_day} if self.opened_day else set())
        return after, moved_days(
            self.before, after, [day for day in days if day >= since], since=since
        )

    def preview(self, rule: dict, visible: Set[UUID]) -> RulePreview:
        """The effect of ``rule`` on the whole series, without a change of anything.

        It names no edited day outside ``visible``.
        """
        first = self.goes_on_as
        edited = replace(self.seen, pattern=RecurrencePattern(rule["pattern"]), config=rule)
        _, moved = self._planned(edited, rule_edited=True)
        lost = [day for day in self.exceptions.lost_in(moved).values() if day.id in visible]
        if edited.pattern == RecurrencePattern.NONE and first in lost:
            lost.remove(first)
        starts_as = first if first is not None and first.id in visible else self.seen
        return RulePreview(starts_as.start_time, tuple(sorted(day.start_time for day in lost)))

    async def finish(self) -> None:
        if self.access_changed:
            members = ContentContinuation(self.events.session, self.events.search_indexer)
            await members.finish_members(ContentType.CALENDAR_EVENT, self.event.id)
        staged = self.staged
        if self.every_day_changed:
            gone = {day.event.id for day in staged.withdrawn}
            staged = replace(
                staged,
                moved=tuple(day for day in self.exceptions.edited.values() if day.id not in gone),
            )
        await finish_days(self.events, staged)

    async def answer(self, seen: CalendarEvent) -> CalendarEvent:
        """``seen``, or the day people opened when the series has lost the first one."""
        day = self.opened_day
        if seen is self.event or day is None:
            return seen
        exceptions = await load_exception_days(self.events.session, [self.event.id])
        stored = Series.of(self.event)
        if day in exceptions.get(self.event.id, ()) or not stored.holds(day):
            return seen
        return project_day(self.event, day, seen_series(stored, exceptions[self.event.id]))


async def stage_goes_on_as(
    events: object, day: CalendarEvent, event: CalendarEvent, *, actor_id: UUID
) -> bool:
    """``event`` stops repeating and goes on as ``day``, which takes the right to edit that day.

    Whoever is invited to the day, has access to it or is kept out of it stays so, and it keeps
    its room. The caller copies the fields, with the text people see in ``day`` right now.
    Returns whether anybody's access to ``event`` changed.
    """
    await events._require_edit(actor_id, event.organization_id, day)
    key = (ContentType.CALENDAR_EVENT, day.id)
    await lock_document(events.session, key)
    document = await load_live_document(events.buffer, events.session, key)
    if document is not None:
        day.description = document.text()
    await stage_guests(events.session, day.id, event.id)
    access_changed = await ContentContinuation(events.session, events.search_indexer).stage_members(
        actor_user_id=actor_id,
        organization_id=event.organization_id,
        content_type=ContentType.CALENDAR_EVENT,
        source_id=day.id,
        target_id=event.id,
        note="The series stopped and goes on as this one of its days",
    )
    await EventBookingOperations(events.session).stage_goes_on_as(day.id, event.id)
    return access_changed


async def stage_days(
    events: object,
    exceptions: SeriesExceptions,
    moved: Mapping[date, MovedDay],
    *,
    source: CalendarEvent,
    target: CalendarEvent,
    before: Series,
    after: Series,
    actor_id: UUID,
    goes_on_as: CalendarEvent | None = None,
) -> StagedDays:
    """Write the exceptions of ``source`` on ``target`` under their new days.

    An edited day the new rule leaves out goes away with its place in the series, and the log of
    the series names it, unless ``target`` goes on as that day. The caller commits.
    """
    followed: list[CalendarEvent] = []
    lost = exceptions.lost_in(moved)
    kept: list[RecurrenceException] = []
    standing: list[RecurrenceException] = []
    for row in exceptions.rows:
        override = exceptions.edited.get(row.original_date)
        place = moved.get(row.original_date)
        await events.session.delete(row)
        if place is None or row.original_date in lost:
            continue
        renewed = RecurrenceException(
            event_id=target.id,
            original_date=place.day,
            is_cancelled=row.is_cancelled,
            override_event_id=row.override_event_id,
            created_at=row.created_at,
        )
        kept.append(renewed)
        if place.takes_place:
            standing.append(renewed)
        if override is None:
            continue
        logged = events._activity_snapshot(override)
        follows = _follow(override, before, after, row.original_date, place.day)
        if follows or source is not target:
            override.recurrence_id = target.id
            override.ical_sequence += 1
            override.updated_at = datetime.now(UTC)
            followed.append(override)
        if follows:
            await events._log_field_changes(override, actor_id, logged)
            await _restage_reminders(events, override)
    # The old rows have to be gone first: a day can move onto the day of another one.
    await events.session.flush()
    events.session.add_all(kept)
    await events.session.flush()

    withdrawn = await stage_withdrawn(
        events.session, source.organization_id, list(lost.values()), events.buffer
    )
    missed = [day for day, override in lost.items() if override is not goes_on_as]
    if missed:
        await events._log_activity(
            target.id,
            actor_id,
            "recurrence_changed",
            field_id="removed_days",
            previous_value=", ".join(day.isoformat() for day in missed),
        )
    await restage_occurrences(
        events.session,
        source=source,
        target=target,
        exceptions=standing,
        override_ids=[override.id for override in exceptions.edited.values()],
        actor_id=actor_id,
    )
    return StagedDays(tuple(followed), tuple(withdrawn))


def _follow(
    override: CalendarEvent, before: Series, after: Series, old_day: date, new_day: date
) -> bool:
    """A day whose start nobody changed goes where its series goes; one that was moved stays."""
    old_start, old_end = before.span_on(old_day)
    if override.start_time != old_start:
        return False
    start, end = after.span_on(new_day)
    own_length = override.end_time - override.start_time
    earlier = (override.start_time, override.end_time, override.timezone, override.is_all_day)
    override.end_time = end if override.end_time == old_end else start + own_length
    override.start_time = start
    if override.timezone == before.timezone:
        override.timezone = after.timezone
    if override.is_all_day == before.is_all_day:
        override.is_all_day = after.is_all_day
    return earlier != (
        override.start_time,
        override.end_time,
        override.timezone,
        override.is_all_day,
    )


async def _restage_reminders(events: object, override: CalendarEvent) -> None:
    await events._delete_reminder_rows(override.id)
    if not override.reminders:
        return
    attending = await events.session.scalars(
        select(EventAttendee.user_id).where(
            EventAttendee.event_id == override.id,
            EventAttendee.status != AttendeeStatus.DECLINED,
        )
    )
    user_ids = list(attending.all())
    if user_ids:
        await events._create_reminder_rows(override, user_ids, override.reminders)


async def finish_days(events: object, staged: StagedDays) -> None:
    """Realtime, mention and search effects, after the commit."""
    for override in staged.moved:
        await publish_event_change(override)
        await publish_event_times(override)
        try:
            await events._index_for_search(override)
        except Exception:
            logger.opt(exception=True).warning("Edited day search projection failed")
    await finish_withdrawn(events.search_indexer, staged.withdrawn)
