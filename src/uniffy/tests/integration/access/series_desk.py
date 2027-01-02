"""One member working on one series the way the web and the phone do, and what they see of it."""

from collections.abc import Sequence
from datetime import date, datetime, timedelta
from unittest.mock import AsyncMock
from uuid import UUID
from zoneinfo import ZoneInfo

import pytest
from connectrpc.code import Code
from connectrpc.errors import ConnectError
from icalendar import Calendar as IcalCalendar
from sqlalchemy import select
from uniffy_proto.cal.v1.calendar_pb import CalendarEvent as ProtoCalendarEvent
from uniffy_proto.cal.v1.calendar_pb import (
    CreateEventRequest,
    DeleteEventRequest,
    ExportCalendarRequest,
    GetEventRequest,
    GetEventsInRangeRequest,
    GetFreeBusyRequest,
    PreviewRecurrenceRequest,
    UpdateEventRequest,
)
from uniffy_proto.cal.v1.calendar_pb import DayOfWeek as Day
from uniffy_proto.cal.v1.calendar_pb import RecurrenceConfig as Rule
from uniffy_proto.cal.v1.calendar_pb import RecurrenceEditScope as Scope
from uniffy_proto.cal.v1.calendar_pb import RecurrencePattern as Pattern

from uniffy.core.converters.proto import datetime_to_timestamp, timestamp_to_datetime
from uniffy.core.models.calendar.calendar import Calendar
from uniffy.core.models.permissions.content_member import ContentMember
from uniffy.core.types import (
    AccessMode,
    CalendarType,
    ContentRole,
    ContentType,
    SubjectType,
    generate_id,
)
from uniffy.domains.scheduling.calendar.occurrences import OccurrenceReference
from uniffy.domains.scheduling.calendar.service import CalendarServiceImpl
from uniffy.tests.integration.access.recording_search import RecordingSearchEngine, recording_indexer
from uniffy.tests.integration.access.rpc_calls import call_rpc

SOFIA = "Europe/Sofia"
NEW_YORK = "America/New_York"
JAN = [date(2031, 1, 6) + timedelta(weeks=week) for week in range(4)]
TUESDAYS = [day + timedelta(days=1) for day in JAN]


class Desk:
    """One member working on one series the way a client does."""

    def __init__(self, session, access, buffer) -> None:
        self.session = session
        self.access = access
        self.search = RecordingSearchEngine()
        self.indexer = recording_indexer(self.search)
        self.service = CalendarServiceImpl(self.indexer, AsyncMock(), buffer)
        self.calendar_id: UUID | None = None
        self.zone = SOFIA
        self.series_id = ""

    async def call(self, name: str, request, *, as_user: UUID | None = None):
        return await call_rpc(
            getattr(self.service, name),
            request,
            user_id=as_user or self.access.member_id,
            organization_id=self.access.org_id,
        )

    def at(self, day: date, hour: int = 10, minute: int = 0) -> datetime:
        return datetime(day.year, day.month, day.day, hour, minute, tzinfo=ZoneInfo(self.zone))

    async def create(
        self, first: date, rule: Rule, *, hour: int = 10, zone: str = SOFIA, **fields
    ) -> str:
        if self.calendar_id is None:
            calendar = Calendar(
                organization_id=self.access.org_id,
                owner_id=self.access.member_id,
                name=f"series-{generate_id().hex[:8]}",
                calendar_type=CalendarType.TEAM,
                access_mode=AccessMode.EXPLICIT_MEMBERS,
            )
            self.session.add(calendar)
            await self.session.commit()
            self.calendar_id = calendar.id
        self.zone = zone
        start = self.at(first, hour)
        response = await self.call(
            "create_event",
            CreateEventRequest(
                organization_id=str(self.access.org_id),
                calendar_id=str(self.calendar_id),
                title="Standup",
                start_time=datetime_to_timestamp(start),
                end_time=datetime_to_timestamp(start + timedelta(hours=1)),
                timezone=zone,
                recurrence=rule,
                no_reminders=fields.pop("no_reminders", True),
                **fields,
            ),
        )
        self.series_id = response.event.id
        return self.series_id

    def day_id(self, day: date) -> str:
        return OccurrenceReference(UUID(self.series_id), day).id

    async def shown(
        self,
        since: date = date(2031, 1, 1),
        until: date = date(2031, 2, 1),
        *,
        as_user: UUID | None = None,
    ) -> list[ProtoCalendarEvent]:
        response = await self.call(
            "get_events_in_range",
            GetEventsInRangeRequest(
                organization_id=str(self.access.org_id),
                start_date=datetime_to_timestamp(self.at(since, 0)),
                end_date=datetime_to_timestamp(self.at(until, 0)),
            ),
            as_user=as_user,
        )
        return list(response.events)

    async def days(self, since: date = date(2031, 1, 1), until: date = date(2031, 2, 1)):
        """``(day, hour, title)`` of everything on the calendar, on the clock of the series."""
        answer = []
        for event in await self.shown(since, until):
            local = timestamp_to_datetime(event.start_time).astimezone(ZoneInfo(self.zone))
            answer.append((local.date(), local.hour, event.title))
        return answer

    async def open(self, event_id: str, *, as_user: UUID | None = None) -> ProtoCalendarEvent:
        response = await self.call(
            "get_event",
            GetEventRequest(event_id=event_id, organization_id=str(self.access.org_id)),
            as_user=as_user,
        )
        return response.event

    async def refusal(self, call) -> Code:
        with pytest.raises(ConnectError) as refused:
            await call
        return refused.value.code

    async def delete(self, day: date | None, scope: Scope = Scope.THIS_EVENT) -> None:
        reach = {"recurrence_edit_scope": scope, "occurrence_date": day.isoformat()} if day else {}
        await self.call(
            "delete_event",
            DeleteEventRequest(
                event_id=self.series_id, organization_id=str(self.access.org_id), **reach
            ),
        )

    async def update(
        self, event_id: str | None = None, *, as_user: UUID | None = None, **fields
    ) -> ProtoCalendarEvent:
        response = await self.call(
            "update_event",
            UpdateEventRequest(
                event_id=event_id or self.series_id,
                organization_id=str(self.access.org_id),
                **fields,
            ),
            as_user=as_user,
        )
        return response.event

    async def edit_day(self, day: date, **fields) -> ProtoCalendarEvent:
        return await self.update(
            recurrence_edit_scope=Scope.THIS_EVENT, occurrence_date=day.isoformat(), **fields
        )

    async def move_day(self, day: date, to: datetime) -> ProtoCalendarEvent:
        return await self.edit_day(
            day,
            start_time=datetime_to_timestamp(to),
            end_time=datetime_to_timestamp(to + timedelta(hours=1)),
        )

    async def move_all(
        self, opened: date, first: datetime, rule: Rule | None = None, **fields
    ) -> ProtoCalendarEvent:
        """``first`` is where the clients put the first day they were told about."""
        if rule is not None:
            fields["recurrence"] = rule
        return await self.update(
            recurrence_edit_scope=Scope.ALL_EVENTS,
            occurrence_date=opened.isoformat(),
            start_time=datetime_to_timestamp(first),
            end_time=datetime_to_timestamp(first + timedelta(hours=1)),
            **fields,
        )

    async def preview(self, rule: Rule, *, as_user: UUID | None = None):
        """``(the start that stays, the starts that go)`` if ``rule`` were saved."""
        response = await self.call(
            "preview_recurrence",
            PreviewRecurrenceRequest(
                event_id=self.series_id, organization_id=str(self.access.org_id), recurrence=rule
            ),
            as_user=as_user,
        )
        return (
            timestamp_to_datetime(response.first_start_time),
            [timestamp_to_datetime(start) for start in response.removed_start_times],
        )

    async def give(self, event_id: str, user_id: UUID, role: ContentRole) -> None:
        self.session.add(
            ContentMember(
                organization_id=self.access.org_id,
                content_type=ContentType.CALENDAR_EVENT,
                content_id=UUID(event_id),
                subject_type=SubjectType.USER,
                subject_id=user_id,
                role=role,
                added_by_user_id=self.access.member_id,
            )
        )
        await self.session.commit()

    async def busy(self) -> list[date]:
        response = await self.call(
            "get_free_busy",
            GetFreeBusyRequest(
                organization_id=str(self.access.org_id),
                user_ids=[str(self.access.member_id)],
                window_start=datetime_to_timestamp(self.at(date(2031, 1, 1), 0)),
                window_end=datetime_to_timestamp(self.at(date(2031, 2, 1), 0)),
            ),
        )
        return [
            timestamp_to_datetime(interval.start_time).astimezone(ZoneInfo(self.zone)).date()
            for interval in response.users[0].intervals
        ]

    async def export(self, since: date, until: date) -> list:
        response = await self.call(
            "export_calendar",
            ExportCalendarRequest(
                organization_id=str(self.access.org_id),
                calendar_id=str(self.calendar_id),
                start_time=datetime_to_timestamp(self.at(since, 0)),
                end_time=datetime_to_timestamp(self.at(until, 0)),
            ),
        )
        return IcalCalendar.from_ical(response.content).walk("VEVENT")

    async def rows(self, model, *where):
        found = await self.session.scalars(
            select(model).where(*where).execution_options(populate_existing=True)
        )
        return list(found.all())


def weekly(*days: Day, **bounds) -> Rule:
    return Rule(
        pattern=Pattern.WEEKLY, interval=1, days_of_week=list(days or (Day.MONDAY,)), **bounds
    )


def standup(days: Sequence[date], hour: int = 10) -> list[tuple[date, int, str]]:
    return [(day, hour, "Standup") for day in days]
