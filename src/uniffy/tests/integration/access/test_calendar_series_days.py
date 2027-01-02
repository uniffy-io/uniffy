"""The days of a series after one of them was cancelled, edited, or moved with all the others.

Every case goes through the calls the web and the phone make, and compares the days the server
answers with.
"""

from datetime import UTC, date, datetime, timedelta
from unittest.mock import AsyncMock
from uuid import UUID

import pytest
from connectrpc.code import Code
from connectrpc.errors import ConnectError
from sqlalchemy import func, select
from uniffy_proto.cal.v1.calendar_pb import (
    AddAttendeesRequest,
    DeleteEventRequest,
    ListEventActivitiesRequest,
)
from uniffy_proto.cal.v1.calendar_pb import DayOfWeek as Day
from uniffy_proto.cal.v1.calendar_pb import EventStatus as ProtoEventStatus
from uniffy_proto.cal.v1.calendar_pb import RecurrenceConfig as Rule
from uniffy_proto.cal.v1.calendar_pb import RecurrenceEditScope as Scope
from uniffy_proto.cal.v1.calendar_pb import RecurrencePattern as Pattern

from uniffy.core.converters.proto import datetime_to_timestamp, timestamp_to_datetime
from uniffy.core.models.calendar.event import CalendarEvent
from uniffy.core.models.calendar.exception import RecurrenceException
from uniffy.core.models.calendar.reminder import EventReminder
from uniffy.core.models.chat.channel import ChannelType, ChatChannel
from uniffy.core.models.rooms.booking import RoomBooking
from uniffy.core.models.rooms.room import Room
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import (
    AccessMode,
    BookingStatus,
    ContentRole,
    ContentType,
    RoomType,
    generate_id,
)
from uniffy.domains.scheduling.calendar.events.recurrence import mutations, relocation
from uniffy.domains.scheduling.calendar.mail.compose import load_bundle
from uniffy.domains.search.operations import SearchOperations
from uniffy.domains.search.queries import UrnAvailability
from uniffy.tests.integration.access.series_desk import JAN, NEW_YORK, TUESDAYS, standup, weekly

pytestmark = pytest.mark.asyncio(loop_scope="session")


class TestFirstDayAlone:
    """ "This event" on the first day takes that day out of its series, like on any other."""

    async def test_deleting_it_leaves_the_others(self, desk) -> None:
        await desk.create(JAN[0], weekly())

        await desk.delete(JAN[0])

        assert await desk.days() == standup(JAN[1:])
        assert await desk.busy() == JAN[1:]

    async def test_editing_it_leaves_one_event_on_it(self, desk) -> None:
        await desk.create(JAN[0], weekly())

        await desk.move_day(JAN[0], desk.at(JAN[0], 15))

        assert await desk.days() == [(JAN[0], 15, "Standup"), *standup(JAN[1:])]
        assert await desk.busy() == JAN
        assert len(await desk.shown()) == len(JAN)

    async def test_the_day_is_read_on_the_clock_of_the_event(self, desk) -> None:
        """At 23:00 in New York the first day is already the next one in UTC."""
        await desk.create(JAN[0], weekly(), hour=23, zone=NEW_YORK)

        await desk.delete(JAN[0])

        assert await desk.days() == standup(JAN[1:], 23)
        assert await desk.busy() == JAN[1:]

    async def test_a_link_to_the_series_opens_its_next_day(self, desk) -> None:
        series_id = await desk.create(JAN[0], weekly())
        assert (await desk.open(desk.day_id(JAN[0]))).id == series_id

        await desk.delete(JAN[0])

        opened = await desk.open(series_id)
        assert (opened.id, opened.occurrence_date) == (desk.day_id(JAN[1]), JAN[1].isoformat())
        assert opened.id in {event.id for event in await desk.shown()}
        assert await desk.refusal(desk.open(desk.day_id(JAN[0]))) == Code.NOT_FOUND
        assert (await desk.open(desk.day_id(JAN[2]))).id == desk.day_id(JAN[2])

    async def test_its_own_link_opens_the_edited_first_day(self, desk) -> None:
        await desk.create(JAN[0], weekly())
        edited = await desk.edit_day(JAN[0], title="Kickoff")

        assert (await desk.open(desk.day_id(JAN[0]))).id == edited.id
        assert (await desk.open(desk.series_id)).id == desk.day_id(JAN[1])

    async def test_a_day_that_is_gone_says_so(self, desk) -> None:
        await desk.create(JAN[0], weekly())
        await desk.delete(JAN[0])

        assert await desk.refusal(desk.delete(JAN[0])) == Code.NOT_FOUND
        assert await desk.refusal(desk.edit_day(JAN[0], title="Late")) == Code.NOT_FOUND
        assert await desk.refusal(desk.delete(TUESDAYS[1])) == Code.NOT_FOUND
        assert await desk.days() == standup(JAN[1:])

    async def test_an_edited_day_is_reached_through_its_date_as_well(self, desk) -> None:
        await desk.create(JAN[0], weekly())
        await desk.edit_day(JAN[0], title="Kickoff")

        again = await desk.edit_day(JAN[0], location="Room 4")
        assert (again.title, again.location) == ("Kickoff", "Room 4")
        assert await desk.days() == [(JAN[0], 10, "Kickoff"), *standup(JAN[1:])]

        await desk.delete(JAN[0])
        assert await desk.days() == standup(JAN[1:])

    async def test_every_day_can_go_one_after_another(self, desk) -> None:
        await desk.create(JAN[0], weekly(max_occurrences=4))

        for index, day in enumerate(JAN[:-1]):
            await desk.delete(day)
            assert await desk.days() == standup(JAN[index + 1 :])
            assert (await desk.open(desk.series_id)).occurrence_date == JAN[index + 1].isoformat()

    async def test_reminders_start_from_the_next_day(self, desk, session) -> None:
        series_id = await desk.create(JAN[0], weekly(), no_reminders=False, reminders=[30])

        await desk.delete(JAN[0])

        (reminder,) = await desk.rows(EventReminder, EventReminder.event_id == UUID(series_id))
        assert reminder.scheduled_at == desk.at(JAN[1], 9, 30)

    async def test_an_export_leaves_the_day_out(self, desk) -> None:
        await desk.create(JAN[0], weekly())
        await desk.delete(JAN[0])

        (series,) = await desk.export(JAN[0], JAN[-1])
        assert series["EXDATE"].dts[0].dt == desk.at(JAN[0])
        assert await desk.export(JAN[0], TUESDAYS[0]) == []

    async def test_search_and_mentions_name_the_next_day(self, desk, session, access) -> None:
        series_id = await desk.create(JAN[0], weekly())
        await desk.delete(JAN[0])
        urns = {
            name: build_content_urn(ContentType.CALENDAR_EVENT, event_id)
            for name, event_id in {
                "series": series_id,
                "first": desk.day_id(JAN[0]),
                "second": desk.day_id(JAN[1]),
            }.items()
        }

        found = await SearchOperations(session, desk.indexer.search).resolve_urns(
            access.member_id, access.org_id, list(urns.values())
        )

        second = desk.at(JAN[1]).astimezone(UTC)
        assert found[urns["first"]].availability is UrnAvailability.DELETED
        assert datetime.fromisoformat(found[urns["second"]].event_start_time) == second
        assert datetime.fromisoformat(found[urns["series"]].event_start_time) == second

    async def test_an_invitation_names_the_next_day(self, desk, session) -> None:
        series_id = await desk.create(JAN[0], weekly())
        await desk.delete(JAN[0])

        bundle = await load_bundle(session, UUID(series_id), desk.access.peer_id)

        assert bundle.seen.start_time == desk.at(JAN[1])
        assert bundle.event.start_time == desk.at(JAN[0])

    async def test_guests_follow_the_series_and_a_block_wins(self, desk, access) -> None:
        series_id = await desk.create(JAN[0], weekly(), attendee_ids=[str(access.peer_id)])
        await desk.delete(JAN[0])
        assert (await desk.open(series_id, as_user=access.peer_id)).id == desk.day_id(JAN[1])

        await desk.give(series_id, access.peer_id, ContentRole.BLOCKED)
        for event_id in (series_id, desk.day_id(JAN[1])):
            refused = desk.open(event_id, as_user=access.peer_id)
            assert await desk.refusal(refused) == Code.PERMISSION_DENIED

    async def test_answers_to_series_calls_are_days_that_take_place(self, desk, access) -> None:
        series_id = await desk.create(JAN[0], weekly())
        await desk.delete(JAN[0])

        added = await desk.call(
            "add_attendees",
            AddAttendeesRequest(
                event_id=series_id,
                organization_id=str(access.org_id),
                user_ids=[str(access.peer_id)],
            ),
        )
        renamed = await desk.update(
            title="Sync",
            recurrence_edit_scope=Scope.ALL_EVENTS,
            occurrence_date=JAN[2].isoformat(),
        )

        assert added.event.id == desk.day_id(JAN[1])
        assert renamed.id == desk.day_id(JAN[2])
        assert await desk.days() == [(day, 10, "Sync") for day in JAN[1:]]


class TestRoomOfTheFirstDay:
    async def _room(self, session, access) -> Room:
        room = Room(
            organization_id=access.org_id,
            owner_id=access.member_id,
            name=f"Atlas {generate_id().hex[:8]}",
            slug=f"atlas-{generate_id().hex[:8]}",
            room_type=RoomType.CONFERENCE_ROOM,
            capacity=4,
            access_mode=AccessMode.OPEN_TO_ORG,
            baseline_role=ContentRole.VIEWER,
        )
        session.add(room)
        await session.commit()
        return room

    async def _booked(self, desk, room_id) -> dict[str, datetime]:
        bookings = await desk.rows(
            RoomBooking,
            RoomBooking.room_id == room_id,
            RoomBooking.status == BookingStatus.CONFIRMED,
        )
        return {str(booking.event_id): booking.start_time for booking in bookings}

    async def test_the_booking_follows_the_series(self, desk, session, access) -> None:
        room_id = (await self._room(session, access)).id
        series_id = await desk.create(JAN[0], weekly(), room_id=str(room_id))

        await desk.delete(JAN[0])

        assert await self._booked(desk, room_id) == {series_id: desk.at(JAN[1])}

    async def test_an_edited_day_keeps_the_room(self, desk, session, access) -> None:
        room_id = (await self._room(session, access)).id
        series_id = await desk.create(JAN[0], weekly(), room_id=str(room_id))

        edited = await desk.move_day(JAN[0], desk.at(JAN[0], 15))

        assert await self._booked(desk, room_id) == {
            edited.id: desk.at(JAN[0], 15),
            series_id: desk.at(JAN[1]),
        }

    async def test_it_is_free_once_no_day_is_left(self, desk, session, access) -> None:
        room_id = (await self._room(session, access)).id
        await desk.create(JAN[0], weekly(max_occurrences=3), room_id=str(room_id))

        for day in JAN[:3]:
            assert list((await self._booked(desk, room_id)).values()) == [desk.at(day)]
            await desk.delete(day)

        assert await desk.days() == []
        assert await self._booked(desk, room_id) == {}

    async def test_only_the_edited_day_has_it_when_that_is_the_last(
        self, desk, session, access
    ) -> None:
        room_id = (await self._room(session, access)).id
        await desk.create(JAN[0], weekly(max_occurrences=2), room_id=str(room_id))
        await desk.delete(JAN[0])

        edited = await desk.move_day(JAN[1], desk.at(JAN[1], 15))

        assert await self._booked(desk, room_id) == {edited.id: desk.at(JAN[1], 15)}

    async def test_the_one_event_left_has_the_room_of_its_day(self, desk, session, access) -> None:
        room_id = (await self._room(session, access)).id
        series_id = await desk.create(JAN[0], weekly(), room_id=str(room_id))
        await desk.move_day(JAN[0], desk.at(JAN[0], 15))

        await desk.update(recurrence=Rule(pattern=Pattern.NONE, interval=1))

        assert await desk.days() == [(JAN[0], 15, "Standup")]
        assert await self._booked(desk, room_id) == {series_id: desk.at(JAN[0], 15)}

    async def test_a_room_taken_then_is_given_up(self, desk, session, access) -> None:
        room_id = (await self._room(session, access)).id
        await desk.create(JAN[0], weekly(), room_id=str(room_id))
        session.add(
            RoomBooking(
                room_id=room_id,
                organization_id=access.org_id,
                user_id=access.peer_id,
                title="Interview",
                start_time=desk.at(JAN[1]),
                end_time=desk.at(JAN[1], 11),
            )
        )
        await session.commit()

        await desk.delete(JAN[0])

        assert await self._booked(desk, room_id) == {"None": desk.at(JAN[1])}
        assert await desk.days() == standup(JAN[1:])


class TestTheRestOfASeriesWithoutItsFirstDay:
    async def test_all_events_from_a_later_day(self, desk) -> None:
        await desk.create(JAN[0], weekly())
        await desk.delete(JAN[0])

        answer = await desk.move_all(JAN[2], desk.at(TUESDAYS[1], 11), weekly(Day.TUESDAY))

        assert await desk.days() == standup(TUESDAYS[1:], 11)
        assert (answer.id, timestamp_to_datetime(answer.start_time)) == (
            desk.series_id,
            desk.at(TUESDAYS[1], 11),
        )

    async def test_a_limited_series_keeps_its_last_day(self, desk) -> None:
        await desk.create(JAN[0], weekly(max_occurrences=4))
        await desk.delete(JAN[0])
        rule = (await desk.open(desk.series_id)).recurrence
        assert rule.max_occurrences == 3

        moved = weekly(Day.TUESDAY, max_occurrences=rule.max_occurrences)
        await desk.move_all(JAN[2], desk.at(TUESDAYS[1]), moved)

        assert await desk.days(until=date(2031, 4, 1)) == standup(TUESDAYS[1:])

    async def test_another_rhythm_starts_from_the_day_people_saw_first(self, desk) -> None:
        await desk.create(JAN[0], weekly())
        await desk.delete(JAN[0])

        await desk.update(
            recurrence=Rule(pattern=Pattern.BIWEEKLY, interval=1, days_of_week=[Day.MONDAY])
        )

        assert await desk.days() == standup([JAN[1], JAN[3]])

    async def test_another_weekday_does_too(self, desk) -> None:
        await desk.create(JAN[0], weekly(max_occurrences=5))
        await desk.delete(JAN[0])

        await desk.update(recurrence=weekly(Day.WEDNESDAY, max_occurrences=4))

        wednesdays = [day + timedelta(days=2) for day in [*JAN[1:], JAN[3] + timedelta(weeks=1)]]
        assert await desk.days(until=date(2031, 4, 1)) == standup([JAN[1], *wednesdays])

    async def test_an_edited_first_day_still_counts_as_one_people_saw(self, desk) -> None:
        await desk.create(JAN[0], weekly(max_occurrences=5))
        await desk.delete(JAN[0])
        await desk.edit_day(JAN[1], title="Kickoff")

        await desk.update(recurrence=weekly(Day.WEDNESDAY, max_occurrences=3))

        wednesdays = [day + timedelta(days=2) for day in [*JAN[1:], JAN[3] + timedelta(weeks=1)]]
        assert await desk.days(until=date(2031, 4, 1)) == [
            (JAN[1], 10, "Kickoff"),
            *standup(wednesdays),
        ]

    async def test_an_edited_first_day_stays_when_the_rest_moves(self, desk) -> None:
        await desk.create(JAN[0], weekly())
        await desk.move_day(JAN[0], desk.at(JAN[0], 15))

        await desk.move_all(JAN[2], desk.at(TUESDAYS[1]), weekly(Day.TUESDAY))

        assert await desk.days() == [(JAN[0], 15, "Standup"), *standup(TUESDAYS[1:])]

    @pytest.mark.parametrize("first_gone", [False, True])
    async def test_this_and_following_from_its_first_day_is_all_of_it(
        self, desk, first_gone
    ) -> None:
        series_id = await desk.create(JAN[0], weekly())
        first = JAN[0]
        if first_gone:
            await desk.delete(JAN[0])
            first = JAN[1]

        answer = await desk.update(
            title="Sync",
            recurrence_edit_scope=Scope.THIS_AND_FOLLOWING,
            occurrence_date=first.isoformat(),
        )
        assert answer.id == (desk.day_id(first) if first_gone else series_id)
        assert await desk.days() == [(day, 10, "Sync") for day in JAN if day >= first]

        await desk.delete(first, Scope.THIS_AND_FOLLOWING)
        assert await desk.days() == []
        assert await desk.refusal(desk.open(series_id)) == Code.NOT_FOUND

    async def test_this_and_following_from_a_later_day(self, desk) -> None:
        await desk.create(JAN[0], weekly(max_occurrences=4))
        await desk.delete(JAN[0])

        split = await desk.update(
            title="Sync",
            recurrence_edit_scope=Scope.THIS_AND_FOLLOWING,
            occurrence_date=JAN[2].isoformat(),
        )

        assert split.id not in (desk.series_id, desk.day_id(JAN[2]))
        assert await desk.days(until=date(2031, 4, 1)) == [
            *standup(JAN[1:2]),
            (JAN[2], 10, "Sync"),
            (JAN[3], 10, "Sync"),
        ]

    async def test_cancelling_it_all_from_the_first_day(self, desk) -> None:
        await desk.create(JAN[0], weekly())

        await desk.update(
            status=ProtoEventStatus.CANCELLED,
            recurrence_edit_scope=Scope.THIS_AND_FOLLOWING,
            occurrence_date=JAN[0].isoformat(),
        )

        shown = await desk.shown()
        assert len(shown) == len(JAN)
        assert {event.status for event in shown} == {ProtoEventStatus.CANCELLED}


class TestChangedDaysOfASeriesThatMoves:
    async def _changed(self, desk, rule: Rule | None = None) -> None:
        """The second day is deleted, the third renamed."""
        await desk.create(JAN[0], rule or weekly())
        await desk.delete(JAN[1])
        await desk.edit_day(JAN[2], title="Review")

    async def test_to_another_weekday(self, desk) -> None:
        await self._changed(desk)

        await desk.move_all(JAN[3], desk.at(TUESDAYS[0]), weekly(Day.TUESDAY))

        assert await desk.days() == [
            (TUESDAYS[0], 10, "Standup"),
            (TUESDAYS[2], 10, "Review"),
            (TUESDAYS[3], 10, "Standup"),
        ]
        assert await desk.busy() == [TUESDAYS[0], TUESDAYS[2], TUESDAYS[3]]

    async def test_to_another_hour(self, desk) -> None:
        await self._changed(desk)

        await desk.move_all(JAN[0], desk.at(JAN[0], 16))

        assert await desk.days() == [
            (JAN[0], 16, "Standup"),
            (JAN[2], 16, "Review"),
            (JAN[3], 16, "Standup"),
        ]

    async def test_by_a_whole_week(self, desk) -> None:
        """Every new day is an old one here, so the days have to move one after another."""
        await self._changed(desk)
        await desk.delete(JAN[3])

        await desk.move_all(JAN[0], desk.at(JAN[1]))

        later = [day + timedelta(weeks=1) for day in JAN]
        assert await desk.days(until=date(2031, 2, 12)) == [
            (later[0], 10, "Standup"),
            (later[2], 10, "Review"),
            (later[3] + timedelta(weeks=1), 10, "Standup"),
        ]

    async def test_a_day_moved_on_its_own_stays_where_it_was_put(self, desk) -> None:
        await desk.create(JAN[0], weekly())
        friday = JAN[1] + timedelta(days=4)
        await desk.move_day(JAN[1], desk.at(friday, 15))

        await desk.move_all(JAN[2], desk.at(TUESDAYS[0]), weekly(Day.TUESDAY))

        assert await desk.days() == [
            (TUESDAYS[0], 10, "Standup"),
            (friday, 15, "Standup"),
            *standup(TUESDAYS[2:]),
        ]

    async def test_a_day_made_longer_follows_with_its_own_length(self, desk) -> None:
        await desk.create(JAN[0], weekly())
        edited = await desk.edit_day(JAN[1], end_time=datetime_to_timestamp(desk.at(JAN[1], 13)))

        await desk.move_all(JAN[2], desk.at(TUESDAYS[0], 11), weekly(Day.TUESDAY))

        moved = await desk.open(edited.id)
        assert timestamp_to_datetime(moved.start_time) == desk.at(TUESDAYS[1], 11)
        assert timestamp_to_datetime(moved.end_time) == desk.at(TUESDAYS[1], 14)

    async def test_an_edited_day_takes_its_reminder_along(self, desk) -> None:
        await desk.create(JAN[0], weekly(), no_reminders=False, reminders=[30])
        edited = await desk.edit_day(JAN[1], title="Review")

        await desk.move_all(JAN[2], desk.at(TUESDAYS[0]), weekly(Day.TUESDAY))

        (reminder,) = await desk.rows(EventReminder, EventReminder.event_id == UUID(edited.id))
        assert reminder.scheduled_at == desk.at(TUESDAYS[1], 9, 30)

    async def test_on_two_weekdays(self, desk) -> None:
        """Monday and Thursday become Tuesday and Friday."""
        await desk.create(JAN[0], weekly(Day.MONDAY, Day.THURSDAY))
        thursdays = [day + timedelta(days=3) for day in JAN]
        await desk.delete(thursdays[0])
        await desk.edit_day(JAN[1], title="Review")

        await desk.move_all(JAN[2], desk.at(TUESDAYS[0]), weekly(Day.TUESDAY, Day.FRIDAY))

        fridays = [day + timedelta(days=1) for day in thursdays]
        assert await desk.days(until=date(2031, 1, 25)) == [
            (TUESDAYS[0], 10, "Standup"),
            (TUESDAYS[1], 10, "Review"),
            (fridays[1], 10, "Standup"),
            (TUESDAYS[2], 10, "Standup"),
            (fridays[2], 10, "Standup"),
        ]

    async def test_monthly_over_the_end_of_a_month(self, desk) -> None:
        """The 31st is the 28th in February, and both move to the 2nd of the month after."""

        def monthly(day: int) -> Rule:
            return Rule(pattern=Pattern.MONTHLY, interval=1, day_of_month=day)

        await desk.create(date(2031, 1, 31), monthly(31))
        await desk.delete(date(2031, 2, 28))
        await desk.edit_day(date(2031, 3, 31), title="Review")

        await desk.move_all(date(2031, 4, 30), desk.at(date(2031, 2, 2)), monthly(2))

        assert await desk.days(until=date(2031, 6, 10)) == [
            (date(2031, 2, 2), 10, "Standup"),
            (date(2031, 4, 2), 10, "Review"),
            (date(2031, 5, 2), 10, "Standup"),
            (date(2031, 6, 2), 10, "Standup"),
        ]

    async def test_across_midnight_in_another_zone(self, desk) -> None:
        await desk.create(JAN[0], weekly(), hour=23, zone=NEW_YORK)
        await desk.delete(JAN[1])
        await desk.edit_day(JAN[2], title="Review")

        await desk.move_all(JAN[3], desk.at(TUESDAYS[0], 1), weekly(Day.TUESDAY))

        assert await desk.days() == [
            (TUESDAYS[0], 1, "Standup"),
            (TUESDAYS[2], 1, "Review"),
            (TUESDAYS[3], 1, "Standup"),
        ]

    async def test_a_rule_edited_along_with_the_day(self, desk) -> None:
        """Every two weeks leaves out the second day, which was deleted, and keeps the third."""
        await self._changed(desk)

        rule = Rule(pattern=Pattern.BIWEEKLY, interval=1, days_of_week=[Day.TUESDAY])
        await desk.move_all(JAN[2], desk.at(TUESDAYS[0]), rule)

        assert await desk.days(until=date(2031, 2, 12)) == [
            (TUESDAYS[0], 10, "Standup"),
            (TUESDAYS[2], 10, "Review"),
            (TUESDAYS[2] + timedelta(weeks=2), 10, "Standup"),
        ]

    async def test_only_the_weekday_of_the_rule(self, desk) -> None:
        """The first day stays on its Monday and the rest of the weeks go to Tuesday."""
        await self._changed(desk)

        await desk.update(recurrence=weekly(Day.TUESDAY))

        assert await desk.days() == [
            (JAN[0], 10, "Standup"),
            (TUESDAYS[0], 10, "Standup"),
            (TUESDAYS[2], 10, "Review"),
            (TUESDAYS[3], 10, "Standup"),
        ]

    async def test_a_day_the_new_rule_leaves_out_is_named_in_the_log(self, desk, access) -> None:
        await desk.create(JAN[0], weekly())
        edited = await desk.edit_day(JAN[1], title="Review")

        await desk.update(
            recurrence=Rule(pattern=Pattern.BIWEEKLY, interval=1, days_of_week=[Day.MONDAY])
        )

        assert await desk.days() == standup([JAN[0], JAN[2]])
        assert await desk.refusal(desk.open(edited.id)) == Code.NOT_FOUND
        log = await desk.call(
            "list_event_activities",
            ListEventActivitiesRequest(event_id=desk.series_id, organization_id=str(access.org_id)),
        )
        removed = [entry for entry in log.activities if entry.field_id == "removed_days"]
        assert [entry.previous_value for entry in removed] == [JAN[1].isoformat()]

    async def test_a_deleted_day_stays_deleted_when_an_end_comes_and_goes(self, desk) -> None:
        await desk.create(JAN[0], weekly())
        await desk.delete(JAN[2])

        await desk.update(recurrence=weekly(max_occurrences=2))
        assert await desk.days() == standup(JAN[:2])
        await desk.update(recurrence=weekly())

        assert await desk.days() == standup([JAN[0], JAN[1], JAN[3]])

    async def test_moving_twice_and_back(self, desk) -> None:
        await self._changed(desk)
        before = await desk.days()

        await desk.move_all(JAN[0], desk.at(TUESDAYS[0], 12), weekly(Day.TUESDAY))
        await desk.move_all(TUESDAYS[3], desk.at(JAN[0]), weekly())

        assert await desk.days() == before

    async def test_a_failure_changes_nothing(self, desk, monkeypatch) -> None:
        await self._changed(desk)
        before = await desk.days()
        monkeypatch.setattr(
            relocation, "restage_occurrences", AsyncMock(side_effect=RuntimeError("down"))
        )

        with pytest.raises(ConnectError):
            await desk.move_all(JAN[3], desk.at(TUESDAYS[0]), weekly(Day.TUESDAY))

        assert await desk.days() == before


class TestDoesNotRepeat:
    async def _ended(self, desk) -> None:
        await desk.update(recurrence=Rule(pattern=Pattern.NONE, interval=1))

    async def test_the_first_day_stays(self, desk) -> None:
        await desk.create(JAN[0], weekly())
        await desk.delete(JAN[1])
        await desk.edit_day(JAN[2], title="Review")

        await self._ended(desk)

        assert await desk.days() == standup(JAN[:1])

    async def test_the_next_one_stays_when_the_first_is_gone(self, desk) -> None:
        await desk.create(JAN[0], weekly())
        await desk.delete(JAN[0])

        await self._ended(desk)

        assert await desk.days() == standup(JAN[1:2])
        assert (await desk.open(desk.series_id)).id == desk.series_id

    async def test_an_edited_first_day_stays_as_it_was_edited(self, desk) -> None:
        await desk.create(JAN[0], weekly())
        await desk.move_day(JAN[0], desk.at(JAN[0], 15))
        await desk.edit_day(
            JAN[0], title="Kickoff", description="Bring a laptop", base_description=""
        )
        await desk.edit_day(JAN[0], meeting_url="https://meet.example.com/kickoff", reminders=[30])

        await self._ended(desk)

        assert await desk.days() == [(JAN[0], 15, "Kickoff")]
        opened = await desk.open(desk.series_id)
        assert (opened.id, opened.description) == (desk.series_id, "Bring a laptop")
        assert opened.meeting_url == "https://meet.example.com/kickoff"
        assert list(opened.reminders) == [30]

    async def test_a_day_with_a_link_of_its_own_leaves_the_channel_of_its_series(
        self, desk, session, access
    ) -> None:
        channel = ChatChannel(
            organization_id=access.org_id,
            owner_id=access.member_id,
            name="standup",
            slug=f"standup-{generate_id().hex[:8]}",
            channel_type=ChannelType.PUBLIC,
        )
        session.add(channel)
        await session.commit()
        await desk.create(JAN[0], weekly(), channel_id=str(channel.id))
        day = await desk.edit_day(JAN[0], title="Kickoff")
        await desk.update(day.id, channel_id="", meeting_url="https://meet.example.com/kickoff")

        await self._ended(desk)

        opened = await desk.open(desk.series_id)
        assert (opened.channel_id or "", opened.meeting_url) == (
            "",
            "https://meet.example.com/kickoff",
        )

    async def test_the_log_names_the_edited_days_that_went_and_not_the_one_left(
        self, desk, access
    ) -> None:
        await desk.create(JAN[0], weekly())
        for day in JAN[:3]:
            await desk.edit_day(day, title="Review")

        await self._ended(desk)

        log = await desk.call(
            "list_event_activities",
            ListEventActivitiesRequest(event_id=desk.series_id, organization_id=str(access.org_id)),
        )
        (removed,) = [entry for entry in log.activities if entry.field_id == "removed_days"]
        assert removed.previous_value == f"{JAN[1]}, {JAN[2]}"


class TestPreviewOfARule:
    """What the clients ask about before a save is what the save does."""

    async def _changed(self, desk) -> None:
        """Mondays and Thursdays. The first day is at 15:00, a Thursday is renamed, one is gone."""
        await desk.create(JAN[0], weekly(Day.MONDAY, Day.THURSDAY))
        await desk.move_day(JAN[0], desk.at(JAN[0], 15))
        await desk.edit_day(JAN[1] + timedelta(days=3), title="Review")
        await desk.delete(JAN[2] + timedelta(days=3))

    @pytest.mark.parametrize(
        ("rule", "goes"),
        [
            (weekly(Day.MONDAY), ["Review"]),
            (weekly(Day.MONDAY, Day.FRIDAY), []),
            (weekly(Day.MONDAY, Day.THURSDAY, max_occurrences=2), ["Review"]),
            (Rule(pattern=Pattern.DAILY, interval=1), []),
            (Rule(pattern=Pattern.NONE, interval=1), ["Review"]),
        ],
        ids=["weekday-out", "weekday-swapped", "shorter", "daily", "stops"],
    )
    async def test_it_names_the_edited_days_that_go(self, desk, rule, goes) -> None:
        await self._changed(desk)
        before = {event.title: event for event in await desk.shown()}

        _, removed = await desk.preview(rule)

        assert removed == [timestamp_to_datetime(before[title].start_time) for title in goes]
        assert {event.title for event in await desk.shown()} == {"Standup", "Review"}
        await desk.update(recurrence=rule)
        assert ("Review" in {event.title for event in await desk.shown()}) == (not goes)

    async def test_it_names_the_day_that_stays(self, desk) -> None:
        stop = Rule(pattern=Pattern.NONE, interval=1)
        await desk.create(JAN[0], weekly())
        assert await desk.preview(stop) == (desk.at(JAN[0]), [])
        await desk.delete(JAN[0])
        assert await desk.preview(stop) == (desk.at(JAN[1]), [])
        wednesday = JAN[1] + timedelta(days=2)
        await desk.move_day(JAN[1], desk.at(wednesday, 14))
        assert await desk.preview(stop) == (desk.at(wednesday, 14), [])

        await desk.update(recurrence=stop)

        assert await desk.days() == [(wednesday, 14, "Standup")]

    async def test_it_is_for_whoever_may_save_the_rule(self, desk, access) -> None:
        await desk.create(JAN[0], weekly(), attendee_ids=[str(access.peer_id)])

        refused = desk.preview(weekly(Day.TUESDAY), as_user=access.peer_id)

        assert await desk.refusal(refused) == Code.PERMISSION_DENIED


class TestAnEditedDayDeletedAfterwards:
    async def _deleted(self, desk) -> None:
        await desk.create(JAN[0], weekly())
        edited = await desk.edit_day(JAN[1], title="Review")
        await desk.call(
            "delete_event",
            DeleteEventRequest(event_id=edited.id, organization_id=str(desk.access.org_id)),
        )

    async def test_the_file_leaves_it_out(self, desk) -> None:
        await self._deleted(desk)

        (series,) = await desk.export(JAN[0], JAN[-1])

        assert [day.dt for day in series["EXDATE"].dts] == [desk.at(JAN[1])]

    async def test_so_does_the_file_of_an_invitation(self, desk) -> None:
        await self._deleted(desk)

        bundle = await load_bundle(desk.session, UUID(desk.series_id), desk.access.peer_id)

        (export,) = bundle.exports
        assert (export.cancelled_dates, export.overrides) == ([JAN[1]], ())


class TestChangedDaysAfterASplit:
    async def test_they_belong_to_the_new_part(self, desk, access) -> None:
        series_id = await desk.create(JAN[0], weekly(), attendee_ids=[str(access.peer_id)])
        await desk.edit_day(JAN[1], title="Early")
        await desk.delete(JAN[3])
        late = JAN[3] + timedelta(weeks=1)
        edited = await desk.edit_day(late, title="Review")

        split = await desk.update(
            recurrence_edit_scope=Scope.THIS_AND_FOLLOWING,
            occurrence_date=JAN[2].isoformat(),
            start_time=datetime_to_timestamp(desk.at(TUESDAYS[2], 11)),
            end_time=datetime_to_timestamp(desk.at(TUESDAYS[2], 12)),
            recurrence=weekly(Day.TUESDAY),
        )

        assert await desk.days(until=date(2031, 2, 12)) == [
            (JAN[0], 10, "Standup"),
            (JAN[1], 10, "Early"),
            (TUESDAYS[2], 11, "Standup"),
            (late + timedelta(days=1), 11, "Review"),
            (late + timedelta(days=8), 11, "Standup"),
        ]
        moved = await desk.open(edited.id, as_user=access.peer_id)
        assert moved.recurrence_id == split.id
        old = await desk.rows(RecurrenceException, RecurrenceException.event_id == UUID(series_id))
        assert [row.original_date for row in old] == [JAN[1]]

    async def test_without_a_new_time_nothing_moves(self, desk) -> None:
        await desk.create(JAN[0], weekly(max_occurrences=6))
        await desk.delete(JAN[3])
        before = await desk.days(until=date(2031, 4, 1))

        await desk.update(
            recurrence_edit_scope=Scope.THIS_AND_FOLLOWING,
            occurrence_date=JAN[1].isoformat(),
            location="Room 4",
        )

        assert await desk.days(until=date(2031, 4, 1)) == before

    async def test_a_deleted_day_stays_away_when_the_rest_is_called_off(self, desk) -> None:
        await desk.create(JAN[0], weekly())
        await desk.delete(JAN[2])

        await desk.update(
            recurrence_edit_scope=Scope.THIS_AND_FOLLOWING,
            occurrence_date=JAN[1].isoformat(),
            status=ProtoEventStatus.CANCELLED,
        )

        assert [
            (timestamp_to_datetime(event.start_time).date(), event.status)
            for event in await desk.shown()
        ] == [
            (JAN[0], ProtoEventStatus.CONFIRMED),
            (JAN[1], ProtoEventStatus.CANCELLED),
            (JAN[3], ProtoEventStatus.CANCELLED),
        ]


async def test_nothing_is_written_when_the_first_day_cannot_go(desk, monkeypatch) -> None:
    await desk.create(JAN[0], weekly())
    monkeypatch.setattr(
        mutations, "stage_provider_push", AsyncMock(side_effect=RuntimeError("down"))
    )

    with pytest.raises(ConnectError):
        await desk.delete(JAN[0])

    assert await desk.days() == standup(JAN)
    stored = await desk.session.scalar(
        select(func.count())
        .select_from(RecurrenceException)
        .where(RecurrenceException.event_id == UUID(desk.series_id))
    )
    assert stored == 0
    row = await desk.session.get(CalendarEvent, UUID(desk.series_id))
    assert row.start_time == desk.at(JAN[0])
