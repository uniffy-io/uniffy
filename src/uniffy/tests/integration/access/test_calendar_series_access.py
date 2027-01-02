"""Who sees which days of a series, on every surface, and what a change of the series does to it.

A day edited on its own has a row of its own. Its series decides who sees it, and a grant, a block
or an invitation on the day itself counts as well.
"""

import asyncio
from datetime import UTC, datetime, timedelta
from unittest.mock import MagicMock
from uuid import UUID

import pytest
from connectrpc.code import Code
from connectrpc.errors import ConnectError
from icalendar import Calendar as IcalCalendar
from sqlalchemy import select
from uniffy_proto.cal.v1.calendar_pb import AddAttendeesRequest, ListEventsRequest
from uniffy_proto.cal.v1.calendar_pb import DayOfWeek as Day
from uniffy_proto.cal.v1.calendar_pb import EventVisibility as ProtoVisibility
from uniffy_proto.cal.v1.calendar_pb import RecurrenceConfig as Rule
from uniffy_proto.cal.v1.calendar_pb import RecurrenceEditScope as Scope
from uniffy_proto.cal.v1.calendar_pb import RecurrencePattern as Pattern

from uniffy.core.audit.actions import Action
from uniffy.core.models.audit.event import AuditEvent
from uniffy.core.models.calendar.attendee import EventAttendee
from uniffy.core.models.calendar.event import CalendarEvent
from uniffy.core.models.calendar.search_acl_refresh import CalendarSearchAclRefresh
from uniffy.core.models.permissions.content_member import ContentMember
from uniffy.core.realtime import publisher
from uniffy.core.search.engine import SearchTerm, all_of
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.search.policy import build_candidate_filter
from uniffy.core.types import AccessMode, ContentRole, ContentType, SubjectType, generate_id
from uniffy.domains.permissions.access import ResourceAudienceResolver, ResourceKey
from uniffy.domains.permissions.members import ContentMembersOperations
from uniffy.domains.scheduling.calendar.events.recurrence import mutations
from uniffy.domains.scheduling.calendar.jobs import search as search_jobs
from uniffy.domains.scheduling.calendar.mail.compose import build_message_document, load_bundle
from uniffy.domains.scheduling.calendar.mail.outbox import CalendarMailKind, EventMailRequest
from uniffy.domains.scheduling.calendar.operations import CalendarEventOperations
from uniffy.domains.scheduling.calendar.realtime import EventRealtimeAdapter
from uniffy.domains.search.operations import SearchOperations
from uniffy.domains.search.queries import UrnAvailability
from uniffy.infrastructure.database import open_session
from uniffy.tests.integration.access.series_desk import JAN, Desk, standup, weekly

pytestmark = pytest.mark.asyncio(loop_scope="session")

STOP = Rule(pattern=Pattern.NONE, interval=1)
EVENT = ContentType.CALENDAR_EVENT


async def surfaces(desk: Desk, event_id: str, user_id: UUID) -> dict[str, bool]:
    """Every way a person meets one event, and whether it lets them in."""
    org_id, row_id = desk.access.org_id, UUID(event_id)
    try:
        opens = (await desk.open(event_id, as_user=user_id)).id == event_id
    except ConnectError as refused:
        assert refused.code == Code.PERMISSION_DENIED
        opens = False
    listed = await desk.call(
        "list_events",
        ListEventsRequest(organization_id=str(org_id), page_size=100),
        as_user=user_id,
    )
    urn = build_content_urn(EVENT, event_id)
    async with open_session() as db:
        found = await SearchOperations(db, desk.indexer.search).resolve_urns(user_id, org_id, [urn])
        told = await ResourceAudienceResolver(db).filter_resource(
            organization_id=org_id, key=ResourceKey(EVENT, row_id), candidate_user_ids=[user_id]
        )
        realtime = EventRealtimeAdapter(desk.indexer)
        alone = await realtime.authorize(db, user_id, org_id, row_id)
        together = (await realtime.authorize_many(db, [user_id], org_id, row_id))[user_id]
    assert alone == together
    return {
        "opens": opens,
        "calendar": event_id in {event.id for event in await desk.shown(as_user=user_id)},
        "list": event_id in {event.id for event in listed.events},
        "mention and search": found[urn].availability is UrnAvailability.AVAILABLE,
        "notification and mail": told == [user_id],
        "live text": alone is not None,
    }


def member(
    access,
    content_id: UUID | str,
    subject_id: UUID,
    role: ContentRole,
    content_type: ContentType = EVENT,
    **fields,
) -> ContentMember:
    group = subject_id in access.group_ids
    return ContentMember(
        organization_id=access.org_id,
        content_type=content_type,
        content_id=UUID(str(content_id)),
        subject_type=SubjectType.GROUP if group else SubjectType.USER,
        subject_id=subject_id,
        role=role,
        added_by_user_id=access.member_id,
        **fields,
    )


async def share_series(desk: Desk) -> None:
    series = await desk.session.get(CalendarEvent, UUID(desk.series_id))
    series.access_mode = AccessMode.EXPLICIT_MEMBERS
    await desk.session.commit()


class TestOneEditedDay:
    @pytest.mark.parametrize("through", ["peer_id", "access_group_id", "invitation"])
    @pytest.mark.parametrize("given", ["series", "day"])
    @pytest.mark.parametrize("blocked", [None, "series", "day"])
    @pytest.mark.parametrize("blocked_as", ["peer_id", "access_group_id"])
    async def test_every_surface_gives_the_same_answer(
        self, desk, session, access, through, given, blocked, blocked_as
    ) -> None:
        if given == blocked and through == blocked_as:
            pytest.skip("one row per person and event")
        rows = {"series": await desk.create(JAN[0], weekly())}
        rows["day"] = (await desk.edit_day(JAN[1], title="Review")).id
        await share_series(desk)
        if through == "invitation":
            session.add(EventAttendee(event_id=UUID(rows[given]), user_id=access.peer_id))
        else:
            session.add(member(access, rows[given], getattr(access, through), ContentRole.EDITOR))
        if blocked is not None:
            session.add(
                member(access, rows[blocked], getattr(access, blocked_as), ContentRole.BLOCKED)
            )
        await session.commit()

        answers = await surfaces(desk, rows["day"], access.peer_id)

        assert set(answers.values()) == {blocked is None}, answers

    @pytest.mark.parametrize("blocked", [None, "series", "day"])
    async def test_readers_of_the_calendar_see_it_until_they_are_blocked(
        self, desk, session, access, blocked
    ) -> None:
        rows = {"series": await desk.create(JAN[0], weekly())}
        rows["day"] = (await desk.edit_day(JAN[1], title="Review")).id
        session.add(
            member(
                access, desk.calendar_id, access.peer_id, ContentRole.EDITOR, ContentType.CALENDAR
            )
        )
        if blocked is not None:
            session.add(member(access, rows[blocked], access.access_group_id, ContentRole.BLOCKED))
        await session.commit()

        answers = await surfaces(desk, rows["day"], access.peer_id)

        assert set(answers.values()) == {blocked is None}, answers

    async def test_nobody_else_sees_it(self, desk, session, access) -> None:
        series_id = await desk.create(JAN[0], weekly())
        day_id = (await desk.edit_day(JAN[1], title="Review")).id
        past = datetime.now(UTC) - timedelta(hours=1)
        session.add_all([
            member(access, series_id, access.owner_id, ContentRole.EDITOR, expires_at=past),
            member(access, day_id, access.admin_id, ContentRole.EDITOR, expires_at=past),
            *(
                member(access, event_id, user_id, ContentRole.EDITOR)
                for event_id in (series_id, day_id)
                for user_id in (access.ghost_id, access.outsider_id)
            ),
            *(
                EventAttendee(event_id=UUID(event_id), user_id=user_id)
                for event_id in (series_id, day_id)
                for user_id in (access.ghost_id, access.outsider_id)
            ),
        ])
        await session.commit()

        for stranger in (access.owner_id, access.admin_id, access.ghost_id, access.outsider_id):
            answers = await surfaces(desk, day_id, stranger)
            assert not any(answers.values()), answers

    async def test_it_is_private_when_its_series_is(self, desk, session, access) -> None:
        await desk.create(JAN[0], weekly())
        day = await desk.edit_day(JAN[1], title="Layoffs")
        session.add(
            member(
                access, desk.calendar_id, access.peer_id, ContentRole.VIEWER, ContentType.CALENDAR
            )
        )
        await session.commit()

        await desk.update(visibility=ProtoVisibility.PRIVATE)

        assert {event.title for event in await desk.shown(as_user=access.peer_id)} == {""}
        assert (await desk.open(day.id, as_user=access.peer_id)).details_hidden
        assert desk.search.indexed(EVENT, day.id)["metadata"]["visibility"] == "PRIVATE"

    async def test_the_mail_of_the_series_leaves_it_out_for_whom_it_is_blocked(
        self, desk, session, access
    ) -> None:
        guests = [str(access.peer_id), str(access.admin_id)]
        series_id = await desk.create(JAN[0], weekly(), attendee_ids=guests)
        day = await desk.edit_day(JAN[1], title="Layoffs")
        session.add(member(access, day.id, access.peer_id, ContentRole.BLOCKED))
        await session.commit()

        async def attached(recipient_id: UUID) -> list[str]:
            request = EventMailRequest(
                delivery_id=generate_id(),
                organization_id=access.org_id,
                recipient_id=recipient_id,
                event_id=UUID(series_id),
                kind=CalendarMailKind.CHANGE,
                occurrence_date=None,
                changes=(),
            )
            bundle = await load_bundle(session, UUID(series_id), recipient_id)
            file = IcalCalendar.from_ical(build_message_document(bundle, request))
            return [str(event["SUMMARY"]) for event in file.walk("VEVENT")]

        assert await attached(access.admin_id) == ["Standup", "Layoffs"]
        assert await attached(access.peer_id) == ["Standup"]


class TestFindingEditedDays:
    """Search asks its index for candidates first, so the index has to know who a day is for."""

    async def _finds(self, desk, event_id: str, user_id: UUID) -> bool:
        candidates = build_candidate_filter(
            organization_id=desk.access.org_id,
            user_id=user_id,
            user_group_ids=(desk.access.access_group_id,),
        )
        this_one = SearchTerm("urn", build_content_urn(EVENT, event_id))
        page = await desk.search.fetch_documents(all_of(candidates, this_one))
        return len(page.documents) == 1

    async def test_a_guest_or_member_of_the_series_finds_them(self, desk, access, session) -> None:
        series_id = await desk.create(JAN[0], weekly())
        await share_series(desk)
        members = ContentMembersOperations(session, desk.indexer)
        await members.add_member(
            access.member_id,
            access.org_id,
            EVENT,
            UUID(series_id),
            SubjectType.USER,
            access.peer_id,
            ContentRole.VIEWER,
        )

        day = await desk.edit_day(JAN[1], title="Review")

        assert await self._finds(desk, day.id, access.peer_id)
        assert not await self._finds(desk, day.id, access.owner_id)
        await desk.call(
            "add_attendees",
            AddAttendeesRequest(
                event_id=series_id,
                organization_id=str(access.org_id),
                user_ids=[str(access.owner_id)],
            ),
        )
        assert await self._finds(desk, day.id, access.owner_id)

    async def test_a_later_share_reaches_them_with_the_next_sweep(
        self, desk, access, session
    ) -> None:
        series_id = await desk.create(JAN[0], weekly())
        await share_series(desk)
        day = await desk.edit_day(JAN[1], title="Review")
        members = ContentMembersOperations(session, desk.indexer)
        peer = (access.org_id, EVENT, UUID(series_id), SubjectType.USER, access.peer_id)

        for change, finds in (
            (members.add_member(access.member_id, *peer, ContentRole.VIEWER), True),
            (members.remove_member(access.member_id, *peer), False),
        ):
            await change
            assert await session.get(CalendarSearchAclRefresh, desk.calendar_id) is not None
            await search_jobs._process_calendar(desk.calendar_id, desk.indexer.search)
            session.expire_all()
            assert await self._finds(desk, day.id, access.peer_id) is finds


class TestWhoSeesTheDaysAfterASplit:
    async def _split(self, desk) -> str:
        event = await desk.update(
            recurrence_edit_scope=Scope.THIS_AND_FOLLOWING,
            occurrence_date=JAN[1].isoformat(),
            location="Room 4",
        )
        return event.id

    @pytest.mark.parametrize("blocked_as", ["peer_id", "access_group_id"])
    async def test_shares_and_blocks_go_on(self, desk, access, blocked_as) -> None:
        series_id = await desk.create(JAN[0], weekly(), attendee_ids=[str(access.peer_id)])
        await share_series(desk)
        desk.session.add_all([
            member(access, series_id, getattr(access, blocked_as), ContentRole.BLOCKED),
            member(access, series_id, access.admin_id, ContentRole.VIEWER),
        ])
        await desk.session.commit()
        edited = await desk.edit_day(JAN[2], title="Review")
        everything = [*standup(JAN[:2]), (JAN[2], 10, "Review"), *standup(JAN[3:])]

        split_id = await self._split(desk)

        assert await desk.days() == everything
        assert await desk.shown(as_user=access.peer_id) == []
        assert len(await desk.shown(as_user=access.admin_id)) == len(JAN)
        for event_id in (split_id, edited.id):
            kept_out = await surfaces(desk, event_id, access.peer_id)
            assert not any(kept_out.values()), kept_out
            assert (await desk.open(event_id, as_user=access.admin_id)).id == event_id
        document = desk.search.indexed(EVENT, split_id)
        assert document["shared_user_ids"] == [str(access.admin_id)]
        field = "blocked_user_ids" if blocked_as == "peer_id" else "blocked_group_ids"
        assert document[field] == [str(getattr(access, blocked_as))]

    async def test_it_gives_nobody_more_than_the_series_did(self, desk, access, session) -> None:
        """An editor splits it, and takes no part of the rights of others along for themselves."""
        soon = datetime.now(UTC) + timedelta(days=1)
        series_id = await desk.create(JAN[0], weekly())
        await share_series(desk)
        session.add_all([
            member(access, series_id, access.peer_id, ContentRole.EDITOR, expires_at=soon),
            member(access, series_id, access.team_id, ContentRole.ADMIN),
            member(access, series_id, access.ghost_id, ContentRole.ADMIN),
            member(
                access,
                series_id,
                access.admin_id,
                ContentRole.EDITOR,
                expires_at=datetime.now(UTC) - timedelta(hours=1),
            ),
        ])
        await session.commit()
        events = CalendarEventOperations(session, desk.indexer, desk.service.buffer)

        split = await events.edit_this_and_following(
            access.peer_id,
            access.org_id,
            UUID(series_id),
            JAN[1],
            call_lifecycle=MagicMock(),
            location="Room 4",
        )

        row = await session.get(CalendarEvent, split.id)
        assert (row.organizer_id, row.access_mode, row.baseline_role) == (
            access.member_id,
            AccessMode.EXPLICIT_MEMBERS,
            None,
        )
        copied = await desk.rows(ContentMember, ContentMember.content_id == split.id)
        assert {(row.subject_id, row.role, row.expires_at) for row in copied} == {
            (access.peer_id, ContentRole.EDITOR, soon),
            (access.team_id, ContentRole.ADMIN, None),
            (access.ghost_id, ContentRole.ADMIN, None),
        }
        for stranger in (access.ghost_id, access.admin_id, access.outsider_id):
            assert not any((await surfaces(desk, str(split.id), stranger)).values())
        log = await desk.rows(
            AuditEvent,
            AuditEvent.resource_id == split.id,
            AuditEvent.action == Action.PERMISSIONS_MEMBER_ADDED,
        )
        assert {entry.actor_user_id for entry in log} == {access.peer_id}
        assert len(log) == len(copied)

    async def test_nothing_is_kept_or_sent_when_it_fails(
        self, desk, access, session, monkeypatch
    ) -> None:
        series_id = await desk.create(JAN[0], weekly())
        await share_series(desk)
        session.add(member(access, series_id, access.peer_id, ContentRole.BLOCKED))
        await session.commit()
        documents = dict(desk.search.documents)
        sent = []

        async def record(channel, payload) -> None:
            sent.append(channel)

        async def fail(*_args, **_kwargs) -> None:
            raise RuntimeError("no queue")

        monkeypatch.setattr(publisher, "publish_to_channel", record)
        monkeypatch.setattr(mutations, "publish_event_change", record)
        monkeypatch.setattr(mutations, "stage_provider_push", fail)

        assert await desk.refusal(self._split(desk)) == Code.INTERNAL

        await session.rollback()
        rows = await desk.rows(CalendarEvent, CalendarEvent.calendar_id == desk.calendar_id)
        assert [str(row.id) for row in rows] == [series_id]
        blocks = await desk.rows(ContentMember, ContentMember.subject_id == access.peer_id)
        assert [str(row.content_id) for row in blocks if row.content_type is EVENT] == [series_id]
        assert (sent, desk.search.documents) == ([], documents)

    async def test_a_block_at_the_same_moment_is_never_lost_from_the_series(
        self, desk, access, session
    ) -> None:
        """Whichever comes first, the two parts end as if one change had waited for the other."""
        for _ in range(6):
            series_id = await desk.create(JAN[0], weekly(), attendee_ids=[str(access.peer_id)])
            await share_series(desk)

            async def block(event_id: str = series_id) -> None:
                async with open_session() as db:
                    await ContentMembersOperations(db, desk.indexer).add_member(
                        access.member_id,
                        access.org_id,
                        EVENT,
                        UUID(event_id),
                        SubjectType.USER,
                        access.peer_id,
                        ContentRole.BLOCKED,
                    )

            split_id, _ = await asyncio.gather(self._split(desk), block())

            first = await surfaces(desk, series_id, access.peer_id)
            first.pop("live text")
            assert not any(first.values()), first
            later = await surfaces(desk, split_id, access.peer_id)
            later.pop("live text")
            copied = await session.scalar(
                select(ContentMember.id).where(
                    ContentMember.content_id == UUID(split_id),
                    ContentMember.role == ContentRole.BLOCKED,
                )
            )
            assert set(later.values()) == {copied is None}, later


class TestStoppingWithAnEditedFirstDay:
    """The series goes on as that one event, for the people of that event."""

    async def _edited(self, desk, access) -> str:
        await desk.create(JAN[0], weekly(), attendee_ids=[str(access.peer_id), str(access.admin_id)])
        day = await desk.edit_day(JAN[0], title="Layoffs")
        return day.id

    async def test_whom_that_day_is_blocked_for_does_not_see_it_now(
        self, desk, access, session, monkeypatch
    ) -> None:
        day_id = await self._edited(desk, access)
        session.add_all([
            member(access, desk.series_id, access.peer_id, ContentRole.EDITOR),
            member(access, day_id, access.peer_id, ContentRole.BLOCKED),
        ])
        await session.commit()
        sent = []

        async def record(channel, payload) -> None:
            sent.append(channel)

        monkeypatch.setattr(publisher, "publish_to_channel", record)

        await desk.update(recurrence=STOP)

        answers = await surfaces(desk, desk.series_id, access.peer_id)
        assert not any(answers.values()), answers
        assert desk.search.indexed(EVENT, desk.series_id)["blocked_user_ids"] == [
            str(access.peer_id)
        ]
        assert f"realtime:perm:CALENDAR_EVENT:{desk.series_id}" in sent
        assert [e.title for e in await desk.shown(as_user=access.admin_id)] == ["Layoffs"]

    async def test_whoever_only_had_that_day_keeps_it(self, desk, access, session) -> None:
        await desk.create(JAN[0], weekly())
        day = await desk.edit_day(JAN[0], title="Kickoff")
        session.add_all([
            member(access, day.id, access.admin_id, ContentRole.EDITOR),
            EventAttendee(event_id=UUID(day.id), user_id=access.peer_id),
        ])
        await session.commit()

        await desk.update(recurrence=STOP)

        for person in (access.admin_id, access.peer_id):
            answers = await surfaces(desk, desk.series_id, person)
            assert all(answers.values()), answers

    async def test_the_same_when_the_rest_of_a_series_stops_there(
        self, desk, access, session
    ) -> None:
        await desk.create(JAN[0], weekly(), attendee_ids=[str(access.peer_id)])
        day = await desk.edit_day(JAN[1], title="Layoffs", meeting_url="https://meet.example.com/1")
        session.add_all([
            member(access, day.id, access.peer_id, ContentRole.BLOCKED),
            EventAttendee(event_id=UUID(day.id), user_id=access.admin_id),
        ])
        await session.commit()

        left = await desk.update(
            recurrence_edit_scope=Scope.THIS_AND_FOLLOWING,
            occurrence_date=JAN[1].isoformat(),
            recurrence=STOP,
        )

        assert await desk.days() == [(JAN[0], 10, "Standup"), (JAN[1], 10, "Layoffs")]
        assert left.meeting_url == "https://meet.example.com/1"
        assert not any((await surfaces(desk, left.id, access.peer_id)).values())
        assert all((await surfaces(desk, left.id, access.admin_id)).values())

    @pytest.mark.parametrize(
        ("on_series", "on_day", "left"),
        [
            ("VIEWER", "EDITOR", "EDITOR"),
            ("EDITOR", "VIEWER", "EDITOR"),
            ("BLOCKED", "EDITOR", "BLOCKED"),
            ("EDITOR", "BLOCKED", "BLOCKED"),
            ("EDITOR expired", "VIEWER", "VIEWER"),
            ("VIEWER", "BLOCKED expired", "VIEWER"),
        ],
    )
    async def test_a_block_wins_and_then_the_higher_role(
        self, desk, access, session, on_series, on_day, left
    ) -> None:
        def given(event_id: str, words: str) -> ContentMember:
            role, *expired = words.split()
            past = datetime.now(UTC) - timedelta(hours=1) if expired else None
            return member(access, event_id, access.peer_id, ContentRole[role], expires_at=past)

        series_id = await desk.create(JAN[0], weekly())
        day = await desk.edit_day(JAN[0], title="Kickoff")
        session.add_all([given(series_id, on_series), given(day.id, on_day)])
        await session.commit()

        await desk.update(recurrence=STOP)

        (row,) = await desk.rows(ContentMember, ContentMember.content_id == UUID(series_id))
        assert (row.role, row.expires_at) == (ContentRole[left], None)

    async def test_someone_blocked_on_it_cannot_make_it_the_only_one(
        self, desk, access, session
    ) -> None:
        day_id = await self._edited(desk, access)
        session.add_all([
            member(access, desk.series_id, access.peer_id, ContentRole.EDITOR),
            member(access, day_id, access.peer_id, ContentRole.BLOCKED),
        ])
        await session.commit()
        before = await desk.days()

        stop = {"recurrence": STOP, "as_user": access.peer_id}
        assert await desk.refusal(desk.update(**stop)) == Code.PERMISSION_DENIED
        refused = desk.preview(STOP, as_user=access.peer_id)
        assert await desk.refusal(refused) == Code.PERMISSION_DENIED

        assert await desk.days() == before


class TestPreviewOfDaysBlockedForSomebody:
    async def test_it_does_not_name_them(self, desk, access, session) -> None:
        thursdays = [day + timedelta(days=3) for day in JAN]
        await desk.create(JAN[0], weekly(Day.MONDAY, Day.THURSDAY))
        first = await desk.move_day(JAN[0], desk.at(JAN[0], 15))
        review = await desk.move_day(thursdays[1], desk.at(thursdays[1], 16))
        await desk.move_day(thursdays[2], desk.at(thursdays[2], 17))
        session.add_all([
            member(access, desk.series_id, access.peer_id, ContentRole.EDITOR),
            member(access, first.id, access.peer_id, ContentRole.BLOCKED),
            member(access, review.id, access.access_group_id, ContentRole.BLOCKED),
        ])
        await session.commit()
        lost = [desk.at(thursdays[1], 16), desk.at(thursdays[2], 17)]

        assert await desk.preview(weekly()) == (desk.at(JAN[0], 15), lost)
        seen = await desk.preview(weekly(), as_user=access.peer_id)
        assert seen == (desk.at(thursdays[0]), lost[1:])

    async def test_it_answers_exactly_whom_the_save_answers(self, desk, access, session) -> None:
        await desk.create(JAN[0], weekly(), attendee_ids=[str(access.peer_id)])
        session.add_all([
            member(access, desk.series_id, access.admin_id, ContentRole.EDITOR),
            member(access, desk.series_id, access.team_id, ContentRole.EDITOR),
            member(access, desk.series_id, access.owner_id, ContentRole.BLOCKED),
            member(
                access, desk.calendar_id, access.owner_id, ContentRole.EDITOR, ContentType.CALENDAR
            ),
        ])
        await session.commit()
        before = await desk.days()

        async def answer(call) -> Code | None:
            try:
                await call
            except ConnectError as refused:
                return refused.code
            return None

        rule = weekly()
        for user_id in access.user_ids:
            asked = await answer(desk.preview(rule, as_user=user_id))
            saved = await answer(desk.update(recurrence=rule, as_user=user_id))
            allowed = user_id in (access.member_id, access.admin_id)
            assert asked == saved == (None if allowed else Code.PERMISSION_DENIED)
        assert await desk.days() == before

    @pytest.mark.parametrize(
        "rule",
        [
            Rule(pattern=Pattern.DAILY, interval=2**31 - 1),
            Rule(pattern=Pattern.YEARLY, interval=9000),
            Rule(pattern=Pattern.WEEKLY, interval=-1),
            Rule(pattern=Pattern.MONTHLY, interval=1, day_of_month=-5),
            Rule(pattern=Pattern.MONTHLY, interval=1, day_of_month=32),
            Rule(pattern=Pattern.DAILY, interval=1, max_occurrences=-1),
        ],
    )
    async def test_a_mad_rule_is_refused_before_it_breaks_the_calendar(self, desk, rule) -> None:
        await desk.create(JAN[0], weekly())

        assert await desk.refusal(desk.preview(rule)) == Code.INVALID_ARGUMENT
        assert await desk.refusal(desk.update(recurrence=rule)) == Code.INVALID_ARGUMENT
        assert await desk.refusal(desk.create(JAN[0], rule)) == Code.INVALID_ARGUMENT
        assert await desk.days() == standup(JAN)
