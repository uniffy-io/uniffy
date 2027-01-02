"""Calendar operations."""

from datetime import date, datetime, timedelta
from uuid import UUID

from loguru import logger
from sqlalchemy import ColumnElement, and_, select

from uniffy.core.errors import ValidationError
from uniffy.core.models.calendar.event import CalendarEvent
from uniffy.core.types import (
    RecurrencePattern,
)
from uniffy.domains.scheduling.calendar.occurrences import (
    load_exception_days_in_range,
    load_seen_series,
    project_day,
)
from uniffy.domains.scheduling.calendar.recurrence import (
    OCCURRENCE_ID_SEPARATOR,
    expand_recurrence,
)
from uniffy.domains.scheduling.calendar.series import Series, is_recurring_master

logger = logger.bind(component="scheduling.calendar.events.recurrence.queries")

# A year of calendar covers every view a client offers; past that the caller is
# asking for a bulk export, which is the interop surface rather than this one.
MAX_RANGE_DAYS = 366


class RecurrenceQueryOperations:
    def __init__(self, events: object) -> None:
        self.events = events
        self.session = events.session
        self.content_type = events.content_type
        self.access_query = events.access_query

    async def get_events_in_range(
        self,
        user_id: UUID,
        organization_id: UUID,
        start_date: datetime,
        end_date: datetime,
        calendar_ids: list[UUID] | None = None,
        category_ids: list[UUID] | None = None,
        channel_id: UUID | None = None,
        visibility_filter: ColumnElement[bool] | None = None,
    ) -> list[CalendarEvent]:
        """Events the user can access in a date range, including recurring expansions."""
        if end_date < start_date:
            raise ValidationError("range", "Range end precedes its start")
        if end_date - start_date > timedelta(days=MAX_RANGE_DAYS):
            raise ValidationError("range", f"Range is capped at {MAX_RANGE_DAYS} days")

        permission_filter = await self.events.event_access_filter(user_id, organization_id)

        base_filters = [
            CalendarEvent.organization_id == organization_id,
            CalendarEvent.is_deleted == False,  # noqa: E712
            permission_filter,
        ]
        if calendar_ids:
            base_filters.append(CalendarEvent.calendar_id.in_(calendar_ids))
        if category_ids:
            base_filters.append(CalendarEvent.category_id.in_(category_ids))
        if channel_id:
            base_filters.append(CalendarEvent.channel_id == channel_id)
        if visibility_filter is not None:
            base_filters.append(visibility_filter)

        query = (
            select(CalendarEvent)
            .where(
                and_(
                    *base_filters,
                    CalendarEvent.start_time < end_date,
                    CalendarEvent.end_time > start_date,
                )
            )
            .order_by(CalendarEvent.start_time.asc())
        )
        result = await self.session.execute(query)
        db_events = list(result.scalars().all())
        seen_ids = {e.id for e in db_events}

        recurring_query = select(CalendarEvent).where(
            and_(
                *base_filters,
                CalendarEvent.recurrence_pattern != RecurrencePattern.NONE,
                CalendarEvent.recurrence_id.is_(None),
                CalendarEvent.start_time < end_date,
            )
        )
        recurring_result = await self.session.execute(recurring_query)
        for event in recurring_result.scalars().all():
            if event.id not in seen_ids:
                db_events.append(event)
                seen_ids.add(event.id)

        return await self._expand_recurring_events(
            db_events,
            start_date,
            end_date,
            edited_day_filter=self.events.not_blocked_filter(user_id, organization_id),
        )

    @staticmethod
    def _parse_master_event_id(event_id: UUID | str) -> UUID:
        """Extract the real master UUID from a possibly synthetic occurrence id."""
        event_id_str = str(event_id)
        if OCCURRENCE_ID_SEPARATOR in event_id_str:
            return UUID(event_id_str.split(OCCURRENCE_ID_SEPARATOR)[0])
        return UUID(event_id_str) if isinstance(event_id, str) else event_id

    @staticmethod
    def _collect_update_kwargs(**fields: object) -> dict:
        return {k: v for k, v in fields.items() if v is not None}

    async def _expand_recurring_events(
        self,
        events: list[CalendarEvent],
        range_start: datetime,
        range_end: datetime,
        *,
        edited_day_filter: ColumnElement[bool],
    ) -> list[CalendarEvent]:
        """Expand recurring masters into virtual occurrences."""
        masters = [event for event in events if is_recurring_master(event)]
        override_events: list[CalendarEvent] = []
        exceptions: dict[UUID, set[date]] = {}
        seen: dict[UUID, Series] = {}
        if masters:
            exceptions = await load_exception_days_in_range(
                self.session, masters, range_start, range_end
            )
            seen = await load_seen_series(
                self.session,
                [
                    event
                    for event in masters
                    if Series.of(event).first_day in exceptions.get(event.id, ())
                ],
            )
            override_result = await self.session.execute(
                select(CalendarEvent).where(
                    and_(
                        CalendarEvent.recurrence_id.in_([event.id for event in masters]),
                        CalendarEvent.is_deleted == False,  # noqa: E712
                        CalendarEvent.start_time < range_end,
                        CalendarEvent.end_time > range_start,
                        edited_day_filter,
                    )
                )
            )
            override_events = list(override_result.scalars().all())

        result: list[CalendarEvent] = []
        for event in events:
            if not is_recurring_master(event):
                result.append(event)
                continue
            occurrences = expand_recurrence(
                start_time=event.start_time,
                end_time=event.end_time,
                recurrence_pattern=event.recurrence_pattern,
                recurrence_config=event.recurrence_config,
                range_start=range_start,
                range_end=range_end,
                exception_dates=exceptions.get(event.id),
                timezone=event.timezone or "UTC",
            )
            series = seen.get(event.id) or Series.of(event)
            result.extend(
                project_day(event, occurrence.occurrence_date, series) for occurrence in occurrences
            )

        # An override is an ordinary row that overlaps the range, so the caller's
        # own query has usually returned it already; re-adding it blindly gives
        # the client two entries under one id.
        seen_ids = {e.id for e in result}
        result.extend(e for e in override_events if e.id not in seen_ids)
        result.sort(key=lambda e: e.start_time)
        return result
