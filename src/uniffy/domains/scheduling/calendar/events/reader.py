"""Session-only calendar event queries."""

from datetime import datetime
from uuid import UUID

from sqlalchemy import ColumnElement, select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.errors import NotFoundError, ValidationError
from uniffy.core.models.calendar.activity import EventActivity
from uniffy.core.models.calendar.attendee import EventAttendee
from uniffy.core.models.calendar.event import CalendarEvent
from uniffy.core.search import SearchIndexer
from uniffy.core.types import RecurrencePattern
from uniffy.domains.scheduling.calendar.events.activity import EventActivityOperations
from uniffy.domains.scheduling.calendar.events.content import EventContentOperations
from uniffy.domains.scheduling.calendar.events.queries import (
    DEFAULT_PAGE_SIZE,
    EventPage,
    EventQueryOperations,
)
from uniffy.domains.scheduling.calendar.events.recurrence.queries import RecurrenceQueryOperations
from uniffy.domains.scheduling.calendar.events.recurrence.relocation import (
    RulePreview,
    SeriesChange,
)
from uniffy.domains.scheduling.calendar.events.registration import register_calendar_content
from uniffy.domains.scheduling.calendar.occurrences import (
    as_seen,
    load_occurrence_targets,
    load_seen_series,
    parse_occurrence_reference,
    project_day,
)
from uniffy.domains.scheduling.calendar.recurrence import check_rule
from uniffy.domains.scheduling.calendar.series import Series


class CalendarEventReader(EventContentOperations):
    def __init__(
        self,
        session: AsyncSession,
        *,
        _search_indexer: SearchIndexer | None = None,
    ) -> None:
        register_calendar_content()
        super().__init__(session, _search_indexer)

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
        return await RecurrenceQueryOperations(self).get_events_in_range(
            user_id,
            organization_id,
            start_date,
            end_date,
            calendar_ids,
            category_ids,
            channel_id,
            visibility_filter,
        )

    @staticmethod
    def _parse_master_event_id(event_id: UUID | str) -> UUID:
        return RecurrenceQueryOperations._parse_master_event_id(event_id)

    async def list_events(
        self,
        user_id: UUID,
        organization_id: UUID,
        calendar_id: UUID | None = None,
        category_id: UUID | None = None,
        start_date: datetime | None = None,
        end_date: datetime | None = None,
        include_deleted: bool = False,
        tag_ids: list[UUID] | None = None,
        page: int = 1,
        page_size: int = 50,
        sort_by: str = "start_time",
        sort_order: str = "asc",
        visibility_filter: ColumnElement[bool] | None = None,
    ) -> tuple[list[CalendarEvent], int]:
        return await EventQueryOperations(self).list_events(
            user_id,
            organization_id,
            calendar_id,
            category_id,
            start_date,
            end_date,
            include_deleted,
            tag_ids,
            page,
            page_size,
            sort_by,
            sort_order,
            visibility_filter,
        )

    async def list_events_in_window(
        self,
        user_id: UUID,
        organization_id: UUID,
        *,
        calendar_id: UUID | None = None,
        start_date: datetime | None = None,
        end_date: datetime | None = None,
        limit: int,
    ) -> tuple[list[CalendarEvent], int]:
        return await EventQueryOperations(self).list_events_in_window(
            user_id,
            organization_id,
            calendar_id=calendar_id,
            start_date=start_date,
            end_date=end_date,
            limit=limit,
        )

    async def list_events_page(
        self,
        user_id: UUID,
        organization_id: UUID,
        calendar_id: UUID | None = None,
        category_id: UUID | None = None,
        start_date: datetime | None = None,
        end_date: datetime | None = None,
        include_deleted: bool = False,
        tag_ids: list[UUID] | None = None,
        page_token: str | None = None,
        page_size: int = DEFAULT_PAGE_SIZE,
        sort_order: str = "asc",
        visibility_filter: ColumnElement[bool] | None = None,
    ) -> EventPage:
        return await EventQueryOperations(self).list_events_page(
            user_id,
            organization_id,
            calendar_id,
            category_id,
            start_date,
            end_date,
            include_deleted,
            tag_ids,
            page_token,
            page_size,
            sort_order,
            visibility_filter,
        )

    async def get_event_with_attendees(
        self,
        user_id: UUID,
        organization_id: UUID,
        event_id: UUID | str,
    ) -> tuple[CalendarEvent, list[tuple[EventAttendee, dict]]]:
        reference = parse_occurrence_reference(str(event_id))
        try:
            master_id = reference.event_id if reference else UUID(str(event_id))
        except ValueError as exc:
            raise ValidationError("event_id", "Invalid event reference") from exc
        event, attendees = await EventQueryOperations(self).get_event_with_attendees(
            user_id,
            organization_id,
            master_id,
        )
        if reference is None:
            (seen,) = await as_seen(self.session, [event])
            return seen, attendees
        targets = await load_occurrence_targets(self.session, organization_id, [reference])
        target = targets[reference]
        if target is None:
            raise NotFoundError("Calendar event", str(event_id))
        if target.event_id != master_id:
            return await EventQueryOperations(self).get_event_with_attendees(
                user_id, organization_id, target.event_id
            )
        series = await load_seen_series(self.session, [event])
        seen = series.get(event.id) or Series.of(event)
        return project_day(event, reference.occurrence_date, seen), attendees

    async def preview_recurrence(
        self, user_id: UUID, organization_id: UUID, event_id: UUID, rule: dict
    ) -> RulePreview:
        """For whoever may save the rule, so they can be asked before days go."""
        check_rule(rule)
        event = await self.get_for_edit(user_id, organization_id, event_id)
        change = await SeriesChange.begin(self, event, None)
        if change is None:
            return RulePreview(event.start_time)
        if rule["pattern"] == RecurrencePattern.NONE and change.goes_on_as is not None:
            await self._require_edit(user_id, organization_id, change.goes_on_as)
        visible = await self.session.scalars(
            select(CalendarEvent.id).where(
                CalendarEvent.recurrence_id == event.id,
                self.not_blocked_filter(user_id, organization_id),
            )
        )
        return change.preview(rule, set(visible))

    async def list_activities(
        self,
        user_id: UUID,
        organization_id: UUID,
        event_id: UUID,
        limit: int = 100,
        offset: int = 0,
    ) -> tuple[list[EventActivity], int]:
        return await EventActivityOperations(self).list_activities(
            user_id,
            organization_id,
            event_id,
            limit,
            offset,
        )
