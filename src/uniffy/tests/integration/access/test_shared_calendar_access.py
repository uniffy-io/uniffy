"""A calendar grant reaches the events filed on that calendar, on every read path.

Event access used to be decided from the event alone, so these walk the same
actors through the point check, both list queries, the batch resolver, the
notification audience and tag visibility, and assert on the rows each returns.
"""

import asyncio
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, MagicMock

import pytest
from connectrpc.code import Code
from connectrpc.errors import ConnectError
from sqlalchemy import delete, func, select
from uniffy_proto.cal.v1.calendar_pb import (
    AddAttendeesRequest,
    ExportEventRequest,
    GetEventRequest,
    ListEventActivitiesRequest,
    RemoveAttendeesRequest,
    UpdateAttendeeRoleRequest,
    UpdateAttendeeStatusRequest,
)
from uniffy_proto.cal.v1.calendar_pb import AttendeeRole as ProtoAttendeeRole
from uniffy_proto.cal.v1.calendar_pb import AttendeeStatus as ProtoAttendeeStatus
from uniffy_proto.cal.v1.calendar_pb import CalendarEvent as ProtoCalendarEvent

from uniffy.core.auth.permissions.visible_sets import build_assignment_visibility_predicate
from uniffy.core.converters.proto import timestamp_to_datetime
from uniffy.core.errors import PermissionDeniedError
from uniffy.core.events import realtime as realtime_events
from uniffy.core.models.calendar.attendee import EventAttendee
from uniffy.core.models.calendar.calendar import Calendar
from uniffy.core.models.calendar.event import CalendarEvent
from uniffy.core.models.calendar.exception import RecurrenceException
from uniffy.core.models.calendar.participant import CalendarEventParticipant, ParticipantResponse
from uniffy.core.models.permissions.content_member import ContentMember
from uniffy.core.models.permissions.org_permission_defaults import (
    OrganizationPermissionDefaults,
)
from uniffy.core.models.tags.tag import Tag, TagAssignment
from uniffy.core.search import SearchIndexer
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import (
    AccessMode,
    AttendeeRole,
    AttendeeStatus,
    CalendarType,
    ContentRole,
    ContentType,
    EventVisibility,
    RecurrencePattern,
    SubjectType,
    generate_id,
)
from uniffy.domains.permissions.access import ResourceAccessResolver, ResourceKey
from uniffy.domains.permissions.access.audience import ResourceAudienceResolver
from uniffy.domains.permissions.access.types import ResourceAccessPurpose
from uniffy.domains.permissions.members import ContentMembersOperations
from uniffy.domains.scheduling.calendar.calendars.reader import CalendarReader
from uniffy.domains.scheduling.calendar.events import attendees as attendee_operations
from uniffy.domains.scheduling.calendar.events.state import event_details_hidden
from uniffy.domains.scheduling.calendar.occurrences import OccurrenceReference
from uniffy.domains.scheduling.calendar.operations import (
    CalendarEventOperations,
    CalendarEventReader,
)
from uniffy.domains.scheduling.calendar.queries import ensure_default_calendar
from uniffy.domains.scheduling.calendar.service import CalendarServiceImpl
from uniffy.domains.search.operations import SearchOperations
from uniffy.domains.search.queries import UrnAvailability
from uniffy.infrastructure.database import open_session
from uniffy.tests.integration.access.recording_search import RecordingSearchEngine, recording_indexer
from uniffy.tests.integration.access.rpc_calls import call_rpc

pytestmark = pytest.mark.asyncio(loop_scope="session")

START = datetime.now(UTC).replace(microsecond=0) + timedelta(days=2)
OUTSIDE_GUEST = "partner@example.com"


@pytest.mark.parametrize("mutation", ["privacy", "move", "title"])
async def test_event_updates_publish_committed_refresh_hints(
    session, access, buffer, monkeypatch, mutation
):
    source = await _calendar(session, access)
    destination = await _calendar(session, access)
    event = await _event(session, access, source.id)
    await _share(session, access, source.id, SubjectType.USER, access.peer_id, ContentRole.VIEWER)
    hints = []

    async def capture(channel, payload):
        async with open_session() as reader:
            stored = await reader.get(CalendarEvent, event.id)
            if mutation == "privacy":
                assert stored.visibility is EventVisibility.PRIVATE
            elif mutation == "move":
                assert stored.calendar_id == destination.id
            else:
                assert stored.title == "Renamed"
        hints.append((channel, payload))

    monkeypatch.setattr(realtime_events, "publish_to_channel", capture)
    changes = {
        "privacy": {"visibility": EventVisibility.PRIVATE},
        "move": {"calendar_id": destination.id},
        "title": {"title": "Renamed"},
    }
    await CalendarEventOperations(session, _indexer(), buffer).update(
        access.member_id, access.org_id, event.id, call_lifecycle=MagicMock(), **changes[mutation]
    )
    expected = (
        realtime_events.NotificationPayloadType.CONTENT_CHANGED
        if mutation == "title"
        else realtime_events.NotificationPayloadType.CONTENT_ACCESS_CHANGED
    )
    matching = [payload for channel, payload in hints if payload["_type"] == expected]
    assert matching
    assert matching[0]["content_id"] == str(event.id)
    assert "title" not in matching[0]
    assert "description" not in matching[0]


def _indexer() -> SearchIndexer:
    return AsyncMock(spec=SearchIndexer)


async def _calendar(session, access, *, name="Team") -> Calendar:
    calendar = Calendar(
        organization_id=access.org_id,
        owner_id=access.member_id,
        name=f"{name}-{generate_id().hex[:8]}",
        calendar_type=CalendarType.TEAM,
        access_mode=AccessMode.EXPLICIT_MEMBERS,
    )
    session.add(calendar)
    await session.commit()
    return calendar


async def _event(session, access, calendar_id, *, private=False) -> CalendarEvent:
    event = CalendarEvent(
        organization_id=access.org_id,
        organizer_id=access.member_id,
        calendar_id=calendar_id,
        title=f"standup-{generate_id().hex[:8]}",
        start_time=START,
        end_time=START + timedelta(hours=1),
        access_mode=AccessMode.OWNER_ONLY,
        visibility=EventVisibility.PRIVATE if private else EventVisibility.STANDARD,
    )
    session.add(event)
    await session.commit()
    return event


async def _share(session, access, calendar_id, subject_type, subject_id, role) -> None:
    await ContentMembersOperations(session, _indexer()).add_member(
        actor_user_id=access.member_id,
        organization_id=access.org_id,
        content_type=ContentType.CALENDAR,
        content_id=calendar_id,
        subject_type=subject_type,
        subject_id=subject_id,
        role=role,
    )


async def _role(session, access, user_id, event) -> ContentRole | None:
    return await CalendarEventReader(session)._resolve_role(user_id, access.org_id, event)


async def _in_range(session, access, user_id) -> set:
    events = await CalendarEventReader(session).get_events_in_range(
        user_id,
        access.org_id,
        START - timedelta(days=1),
        START + timedelta(days=1),
    )
    return {event.id for event in events}


async def _in_page(session, access, user_id) -> set:
    page = await CalendarEventReader(session).list_events_page(
        user_id,
        access.org_id,
        start_date=START - timedelta(days=1),
        end_date=START + timedelta(days=1),
    )
    return {event.id for event in page.events}


async def _decision(session, access, user_id, event_id):
    key = ResourceKey(ContentType.CALENDAR_EVENT, event_id)
    decisions = await ResourceAccessResolver(session).resolve(
        actor_id=user_id,
        organization_id=access.org_id,
        keys=[key],
        purpose=ResourceAccessPurpose.SEARCH,
    )
    return decisions[key]


async def _audience(session, access, event_id) -> set:
    return set(
        await ResourceAudienceResolver(session).filter_resource(
            organization_id=access.org_id,
            key=ResourceKey(ContentType.CALENDAR_EVENT, event_id),
            candidate_user_ids=[
                access.owner_id,
                access.admin_id,
                access.member_id,
                access.peer_id,
                access.ghost_id,
                access.outsider_id,
            ],
        )
    )


async def _tag_reaches(session, access, user_id, events) -> set:
    """Ids of ``events`` whose tag assignment ``user_id`` can see."""
    slug = f"tagged-{generate_id().hex[-12:]}"
    tag = Tag(organization_id=access.org_id, name=slug, slug=slug, created_by=access.member_id)
    session.add(tag)
    await session.flush()
    session.add_all([
        TagAssignment(
            tag_id=tag.id,
            content_urn=event.urn,
            content_type=ContentType.CALENDAR_EVENT.value,
            assigned_by=access.member_id,
        )
        for event in events
    ])
    await session.commit()
    predicate = await build_assignment_visibility_predicate(
        session, user_id=user_id, organization_id=access.org_id
    )
    urns = (
        await session.execute(
            select(TagAssignment.content_urn).where(TagAssignment.tag_id == tag.id, predicate)
        )
    ).scalars()
    by_urn = {event.urn: event.id for event in events}
    return {by_urn[urn] for urn in urns}


async def _block_on_event(session, access, event_id, user_id) -> None:
    session.add(
        ContentMember(
            organization_id=access.org_id,
            content_type=ContentType.CALENDAR_EVENT,
            content_id=event_id,
            subject_type=SubjectType.USER,
            subject_id=user_id,
            role=ContentRole.BLOCKED,
            added_by_user_id=access.member_id,
        )
    )
    await session.commit()


class TestGroupViewerOnATeamCalendar:
    """peer reaches the calendar through the access group; nobody else was granted it."""

    async def test_every_read_path_admits_the_viewer_and_nobody_else(self, session, access) -> None:
        calendar = await _calendar(session, access)
        await _share(
            session,
            access,
            calendar.id,
            SubjectType.GROUP,
            access.access_group_id,
            ContentRole.VIEWER,
        )
        event = await _event(session, access, calendar.id)

        assert await _role(session, access, access.peer_id, event) is ContentRole.VIEWER
        assert event.id in await _in_range(session, access, access.peer_id)
        assert event.id in await _in_page(session, access, access.peer_id)
        decision = await _decision(session, access, access.peer_id, event.id)
        assert decision.can_view and decision.role is ContentRole.VIEWER
        assert await _audience(session, access, event.id) == {access.member_id, access.peer_id}
        assert await _tag_reaches(session, access, access.peer_id, [event]) == {event.id}

        # The org admin holds no grant and gets no bypass; the deactivated and
        # foreign members reach nothing either.
        for stranger in (access.admin_id, access.ghost_id, access.outsider_id):
            assert await _role(session, access, stranger, event) is None
            assert event.id not in await _in_range(session, access, stranger)
            assert event.id not in await _in_page(session, access, stranger)
            assert not (await _decision(session, access, stranger, event.id)).can_view
        assert await _tag_reaches(session, access, access.admin_id, [event]) == set()

    async def test_a_viewer_cannot_edit(self, buffer, session, access) -> None:
        calendar = await _calendar(session, access)
        await _share(
            session, access, calendar.id, SubjectType.USER, access.peer_id, ContentRole.VIEWER
        )
        event = await _event(session, access, calendar.id)
        event_id, title = event.id, event.title

        with pytest.raises(PermissionDeniedError):
            await CalendarEventOperations(session, _indexer(), buffer).update(
                user_id=access.peer_id,
                organization_id=access.org_id,
                event_id=event_id,
                title="renamed by a viewer",
                call_lifecycle=MagicMock(),
            )
        await session.rollback()

        assert (
            await session.scalar(select(CalendarEvent.title).where(CalendarEvent.id == event_id))
            == title
        )

    async def test_a_calendar_editor_edits_events_others_organized(
        self, buffer, session, access
    ) -> None:
        calendar = await _calendar(session, access)
        await _share(
            session, access, calendar.id, SubjectType.USER, access.peer_id, ContentRole.EDITOR
        )
        event = await _event(session, access, calendar.id)

        assert await _role(session, access, access.peer_id, event) is ContentRole.EDITOR
        updated = await CalendarEventOperations(session, _indexer(), buffer).update(
            user_id=access.peer_id,
            organization_id=access.org_id,
            event_id=event.id,
            title="moved to Thursday",
            call_lifecycle=MagicMock(),
        )

        assert updated.title == "moved to Thursday"
        assert updated.organizer_id == access.member_id

    async def test_owning_the_calendar_confers_admin_not_organizer(self, session, access) -> None:
        calendar = Calendar(
            organization_id=access.org_id,
            owner_id=access.peer_id,
            name=f"peer-{generate_id().hex[:8]}",
            access_mode=AccessMode.OWNER_ONLY,
        )
        session.add(calendar)
        await session.commit()
        event = await _event(session, access, calendar.id)

        assert await _role(session, access, access.peer_id, event) is ContentRole.ADMIN
        assert await _role(session, access, access.member_id, event) is ContentRole.OWNER

    async def test_private_details_stay_hidden_from_viewers_only(self, session, access) -> None:
        calendar = await _calendar(session, access)
        await _share(
            session, access, calendar.id, SubjectType.USER, access.peer_id, ContentRole.VIEWER
        )
        event = await _event(session, access, calendar.id, private=True)

        viewer_role = await _role(session, access, access.peer_id, event)
        assert event_details_hidden(event, access.peer_id, viewer_role, False)

        await ContentMembersOperations(session, _indexer()).update_member_role(
            actor_user_id=access.member_id,
            organization_id=access.org_id,
            content_type=ContentType.CALENDAR,
            content_id=calendar.id,
            subject_type=SubjectType.USER,
            subject_id=access.peer_id,
            new_role=ContentRole.EDITOR,
        )
        editor_role = await _role(session, access, access.peer_id, event)
        assert not event_details_hidden(event, access.peer_id, editor_role, False)


class TestBlockedPrecedence:
    async def test_an_event_block_beats_the_calendar_grant(self, session, access) -> None:
        calendar = await _calendar(session, access)
        await _share(
            session, access, calendar.id, SubjectType.USER, access.peer_id, ContentRole.EDITOR
        )
        event = await _event(session, access, calendar.id)
        await _block_on_event(session, access, event.id, access.peer_id)

        assert await _role(session, access, access.peer_id, event) is None
        assert event.id not in await _in_range(session, access, access.peer_id)
        assert event.id not in await _in_page(session, access, access.peer_id)
        assert not (await _decision(session, access, access.peer_id, event.id)).can_view
        assert access.peer_id not in await _audience(session, access, event.id)

    async def test_a_series_block_hides_its_edited_occurrences(self, session, access) -> None:
        """The block sits on the master; the edited occurrence row has its own id
        and a copied open policy, and neither may carry it back in."""
        calendar = await _calendar(session, access)
        await _share(
            session, access, calendar.id, SubjectType.USER, access.peer_id, ContentRole.EDITOR
        )
        master = await _event(session, access, calendar.id)
        master.recurrence_pattern = RecurrencePattern.WEEKLY
        edited = CalendarEvent(
            organization_id=access.org_id,
            organizer_id=access.member_id,
            calendar_id=calendar.id,
            recurrence_id=master.id,
            title="edited occurrence",
            start_time=START + timedelta(hours=2),
            end_time=START + timedelta(hours=3),
            access_mode=AccessMode.OPEN_TO_ORG,
            baseline_role=ContentRole.VIEWER,
        )
        session.add(edited)
        await session.commit()
        await _block_on_event(session, access, master.id, access.peer_id)

        in_range = await _in_range(session, access, access.peer_id)
        in_page = await _in_page(session, access, access.peer_id)
        assert master.id not in in_range and edited.id not in in_range
        assert master.id not in in_page and edited.id not in in_page
        assert await _role(session, access, access.peer_id, edited) is None
        assert await _tag_reaches(session, access, access.peer_id, [master, edited]) == set()

    async def test_a_calendar_block_leaves_the_invitation(self, session, access) -> None:
        calendar = await _calendar(session, access)
        await _share(
            session, access, calendar.id, SubjectType.USER, access.peer_id, ContentRole.BLOCKED
        )
        event = await _event(session, access, calendar.id)
        session.add(EventAttendee(event_id=event.id, user_id=access.peer_id))
        await session.commit()

        assert await _role(session, access, access.peer_id, event) is ContentRole.VIEWER
        assert event.id in await _in_range(session, access, access.peer_id)
        assert (await _decision(session, access, access.peer_id, event.id)).can_view


class TestGroupMembershipChurn:
    async def test_inactive_group_rows_and_members_confer_nothing(self, session, access) -> None:
        """The team group holds an active member, a deactivated member, and an
        inactive membership row for peer; only the active member gets through."""
        calendar = Calendar(
            organization_id=access.org_id,
            owner_id=access.owner_id,
            name=f"platform-{generate_id().hex[:8]}",
            access_mode=AccessMode.EXPLICIT_MEMBERS,
        )
        session.add(calendar)
        await session.commit()
        await ContentMembersOperations(session, _indexer()).add_member(
            actor_user_id=access.owner_id,
            organization_id=access.org_id,
            content_type=ContentType.CALENDAR,
            content_id=calendar.id,
            subject_type=SubjectType.GROUP,
            subject_id=access.team_id,
            role=ContentRole.VIEWER,
        )
        event = CalendarEvent(
            organization_id=access.org_id,
            organizer_id=access.owner_id,
            calendar_id=calendar.id,
            title="platform sync",
            start_time=START,
            end_time=START + timedelta(hours=1),
            access_mode=AccessMode.OWNER_ONLY,
        )
        session.add(event)
        await session.commit()

        assert await _role(session, access, access.member_id, event) is ContentRole.VIEWER
        assert await _role(session, access, access.peer_id, event) is None
        assert await _role(session, access, access.ghost_id, event) is None
        assert await _audience(session, access, event.id) == {access.owner_id, access.member_id}


class TestOrganizationDefaultsCannotOpenCalendars:
    async def test_an_open_calendar_default_opens_no_existing_calendar(
        self, session, access
    ) -> None:
        mine = await ensure_default_calendar(session, access.org_id, access.member_id)
        event = await _event(session, access, mine.id)
        session.add(
            OrganizationPermissionDefaults(
                organization_id=access.org_id,
                content_type=ContentType.CALENDAR,
                default_access_mode=AccessMode.OPEN_TO_ORG,
                default_baseline_role=ContentRole.EDITOR,
                updated_by_user_id=access.owner_id,
            )
        )
        await session.commit()
        try:
            assert mine.access_mode is AccessMode.OWNER_ONLY
            assert await _role(session, access, access.peer_id, event) is None
            assert event.id not in await _in_range(session, access, access.peer_id)
        finally:
            await session.execute(
                delete(OrganizationPermissionDefaults).where(
                    OrganizationPermissionDefaults.organization_id == access.org_id
                )
            )
            await session.commit()


class TestInheritedBaseline:
    async def test_an_open_calendar_without_a_baseline_reads_as_viewer_everywhere(
        self, session, access
    ) -> None:
        """No org default carries a calendar baseline, so the VIEWER floor applies on
        the list path exactly as on the point check."""
        calendar = await _calendar(session, access)
        calendar.access_mode = AccessMode.OPEN_TO_ORG
        calendar.baseline_role = None
        await session.commit()
        event = await _event(session, access, calendar.id)

        assert await _role(session, access, access.peer_id, event) == ContentRole.VIEWER
        assert event.id in await _in_range(session, access, access.peer_id)
        listed = await CalendarReader(session).list_calendars(access.peer_id, access.org_id)
        assert calendar.id in {listing.calendar.id for listing in listed}


class TestDefaultCalendar:
    async def test_concurrent_first_requests_share_one_default(self, session, access) -> None:
        async def ensure():
            async with open_session() as own_session:
                return (await ensure_default_calendar(own_session, access.org_id, access.peer_id)).id

        ids = await asyncio.gather(*(ensure() for _ in range(4)))

        assert len(set(ids)) == 1
        assert (
            await session.scalar(
                select(func.count())
                .select_from(Calendar)
                .where(
                    Calendar.organization_id == access.org_id,
                    Calendar.owner_id == access.peer_id,
                    Calendar.is_default == True,  # noqa: E712
                )
            )
            == 1
        )


class TestCalendarAdminsManageEventSharing:
    async def _invite_owner(self, session, access, actor_id, event_id) -> None:
        await ContentMembersOperations(session, _indexer()).add_member(
            actor_user_id=actor_id,
            organization_id=access.org_id,
            content_type=ContentType.CALENDAR_EVENT,
            content_id=event_id,
            subject_type=SubjectType.USER,
            subject_id=access.owner_id,
            role=ContentRole.VIEWER,
        )

    async def _shared_event(self, session, access, role) -> CalendarEvent:
        calendar = await _calendar(session, access)
        await _share(session, access, calendar.id, SubjectType.USER, access.peer_id, role)
        event = await _event(session, access, calendar.id)
        event.access_mode = AccessMode.EXPLICIT_MEMBERS
        await session.commit()
        return event

    async def test_a_calendar_admin_shares_an_event_filed_by_someone_else(
        self, session, access
    ) -> None:
        event = await self._shared_event(session, access, ContentRole.ADMIN)
        event_id = event.id

        await self._invite_owner(session, access, access.peer_id, event_id)

        members = await ContentMembersOperations(session, _indexer()).list_members(
            access.peer_id, access.org_id, ContentType.CALENDAR_EVENT, event_id
        )
        assert access.owner_id in {member.subject_id for member in members}

    async def test_a_calendar_editor_cannot_share_it(self, session, access) -> None:
        event = await self._shared_event(session, access, ContentRole.EDITOR)
        event_id = event.id

        with pytest.raises(PermissionDeniedError):
            await self._invite_owner(session, access, access.peer_id, event_id)

    async def test_an_event_block_beats_the_calendar_admin(self, session, access) -> None:
        event = await self._shared_event(session, access, ContentRole.ADMIN)
        event_id = event.id
        await _block_on_event(session, access, event_id, access.peer_id)

        with pytest.raises(PermissionDeniedError):
            await self._invite_owner(session, access, access.peer_id, event_id)


async def _series(session, access, *, hidden_guests=False, private=False) -> CalendarEvent:
    """A daily series of member with peer and admin invited, and a guest from outside."""
    calendar = await _calendar(session, access)
    series = await _event(session, access, calendar.id, private=private)
    series.recurrence_pattern = RecurrencePattern.DAILY
    series.recurrence_config = {"interval": 1}
    series.guest_list_hidden = hidden_guests
    invited = [
        (access.member_id, AttendeeRole.ORGANIZER, AttendeeStatus.ACCEPTED),
        (access.peer_id, AttendeeRole.REQUIRED, AttendeeStatus.TENTATIVE),
        (access.admin_id, AttendeeRole.OPTIONAL, AttendeeStatus.PENDING),
    ]
    session.add_all([
        EventAttendee(event_id=series.id, user_id=user_id, role=role, status=status)
        for user_id, role, status in invited
    ])
    listed = [
        (f"{role.value.lower()}@example.com", user_id, role, ParticipantResponse(status.value))
        for user_id, role, status in invited
    ]
    session.add_all([
        CalendarEventParticipant(
            organization_id=access.org_id,
            event_id=series.id,
            email=email,
            user_id=user_id,
            is_organizer=role == AttendeeRole.ORGANIZER,
            response=response,
        )
        for email, user_id, role, response in [
            *listed,
            (OUTSIDE_GUEST, None, AttendeeRole.REQUIRED, ParticipantResponse.DECLINED),
        ]
    ])
    await session.commit()
    return series


async def _edited_day(session, access, series, days, *, cancelled=False) -> CalendarEvent:
    """One day of ``series`` with a row of its own, two hours later and with no guests yet.

    A day moved here leaves the exception uncancelled; one moved by a feed, an import or a
    provider marks it cancelled as well.
    """
    edited = CalendarEvent(
        organization_id=access.org_id,
        organizer_id=series.organizer_id,
        calendar_id=series.calendar_id,
        recurrence_id=series.id,
        title="edited day",
        start_time=series.start_time + timedelta(days=days, hours=2),
        end_time=series.end_time + timedelta(days=days, hours=2),
        guest_list_hidden=series.guest_list_hidden,
        visibility=series.visibility,
        access_mode=series.access_mode,
    )
    session.add(edited)
    await session.flush()
    session.add(
        RecurrenceException(
            event_id=series.id,
            original_date=(series.start_time + timedelta(days=days)).date(),
            is_cancelled=cancelled,
            override_event_id=edited.id,
        )
    )
    await session.commit()
    return edited


def _day(series, days) -> str:
    return OccurrenceReference(series.id, (series.start_time + timedelta(days=days)).date()).id


def _service(buffer=None) -> CalendarServiceImpl:
    return CalendarServiceImpl(_indexer(), AsyncMock(), buffer)


async def _open(access, user_id, event_id) -> ProtoCalendarEvent:
    response = await call_rpc(
        _service().get_event,
        GetEventRequest(event_id=str(event_id), organization_id=str(access.org_id)),
        user_id=user_id,
        organization_id=access.org_id,
    )
    return response.event


async def _refusal(access, user_id, event_id) -> Code:
    with pytest.raises(ConnectError) as refused:
        await _open(access, user_id, event_id)
    return refused.value.code


def _answers(event) -> dict[str, ProtoAttendeeStatus]:
    return {attendee.id: attendee.status for attendee in event.attendees}


def _listed(event) -> set[str]:
    return {participant.email for participant in event.participants}


class TestOpeningOneDayOfASeries:
    """GetEvent takes the id an expanded day carries and answers it from the series."""

    @pytest.mark.parametrize("viewer", ["member_id", "peer_id"])
    async def test_a_later_day_shows_the_guests_and_answers_of_its_series(
        self, session, access, viewer
    ) -> None:
        series = await _series(session, access)
        viewer_id = getattr(access, viewer)

        whole = await _open(access, viewer_id, series.id)
        day = await _open(access, viewer_id, _day(series, 3))

        assert day.id == _day(series, 3)
        assert day.occurrence_date == (START + timedelta(days=3)).date().isoformat()
        assert timestamp_to_datetime(day.start_time) == START + timedelta(days=3)
        assert _answers(day) == {
            str(access.member_id): ProtoAttendeeStatus.ACCEPTED,
            str(access.peer_id): ProtoAttendeeStatus.TENTATIVE,
            str(access.admin_id): ProtoAttendeeStatus.PENDING,
        }
        assert OUTSIDE_GUEST in _listed(day)
        assert day.participants == whole.participants
        assert day.attendees == whole.attendees
        assert day.user_role == whole.user_role
        stored = await session.scalar(
            select(CalendarEvent)
            .where(CalendarEvent.id == series.id)
            .execution_options(populate_existing=True)
        )
        assert stored.start_time == START

    async def test_a_hidden_guest_list_stays_hidden_on_every_day(self, session, access) -> None:
        series = await _series(session, access, hidden_guests=True)

        for event_id in (series.id, _day(series, 3)):
            guest_view = await _open(access, access.peer_id, event_id)
            assert set(_answers(guest_view)) == {str(access.member_id), str(access.peer_id)}
            assert _listed(guest_view) == {"organizer@example.com", "required@example.com"}
            owner_view = await _open(access, access.member_id, event_id)
            assert len(owner_view.attendees) == 3
            assert OUTSIDE_GUEST in _listed(owner_view)

    async def test_nobody_gets_in_through_a_day_who_cannot_open_the_series(
        self, session, access
    ) -> None:
        series = await _series(session, access)
        edited = await _edited_day(session, access, series, 2)

        for stranger in (access.owner_id, access.ghost_id, access.outsider_id):
            for event_id in (series.id, _day(series, 3), _day(series, 2), edited.id):
                assert await _refusal(access, stranger, event_id) == Code.PERMISSION_DENIED

    async def test_private_details_stay_hidden_on_every_day(self, session, access) -> None:
        series = await _series(session, access, private=True)
        await _share(
            session,
            access,
            series.calendar_id,
            SubjectType.USER,
            access.owner_id,
            ContentRole.VIEWER,
        )

        day = await _open(access, access.owner_id, _day(series, 3))

        assert day.details_hidden
        assert (day.title, list(day.attendees), list(day.participants)) == ("", [], [])

    @pytest.mark.parametrize("cancelled", [False, True])
    async def test_an_edited_day_shows_its_own_row(self, session, access, cancelled) -> None:
        series = await _series(session, access)
        edited = await _edited_day(session, access, series, 2, cancelled=cancelled)
        session.add(
            EventAttendee(event_id=edited.id, user_id=access.peer_id, status=AttendeeStatus.DECLINED)
        )
        await session.commit()

        day = await _open(access, access.peer_id, _day(series, 2))

        assert (day.id, day.title) == (str(edited.id), "edited day")
        assert _answers(day) == {str(access.peer_id): ProtoAttendeeStatus.DECLINED}
        assert _listed(day) == set()

    async def test_a_cancelled_day_does_not_open(self, session, access) -> None:
        series = await _series(session, access)
        session.add(
            RecurrenceException(
                event_id=series.id,
                original_date=(START + timedelta(days=2)).date(),
                is_cancelled=True,
            )
        )
        await session.commit()

        assert await _refusal(access, access.peer_id, _day(series, 2)) == Code.NOT_FOUND
        assert (await _open(access, access.peer_id, _day(series, 3))).id == _day(series, 3)

    async def test_an_edited_day_that_was_deleted_does_not_open(self, session, access) -> None:
        series = await _series(session, access)
        edited = await _edited_day(session, access, series, 2, cancelled=True)
        edited.is_deleted = True
        await session.commit()

        assert await _refusal(access, access.member_id, _day(series, 2)) == Code.NOT_FOUND

    async def test_a_mention_of_an_edited_day_follows_its_row(self, session, access) -> None:
        series = await _series(session, access)
        edited = await _edited_day(session, access, series, 2, cancelled=True)
        indexer = recording_indexer(RecordingSearchEngine())
        for event in (series, edited):
            await CalendarEventReader(session, _search_indexer=indexer)._index_for_search(event)
        urn = build_content_urn(ContentType.CALENDAR_EVENT, _day(series, 2))

        async def mentioned():
            resolved = await SearchOperations(session, indexer.search).resolve_urns(
                access.peer_id, access.org_id, [urn]
            )
            return resolved[urn]

        assert (await mentioned()).title == "edited day"
        edited.is_deleted = True
        await session.commit()
        assert (await mentioned()).availability is UrnAvailability.DELETED

    async def test_a_grant_on_the_series_opens_its_edited_day(self, session, access) -> None:
        series = await _series(session, access)
        edited = await _edited_day(session, access, series, 2)
        session.add(
            ContentMember(
                organization_id=access.org_id,
                content_type=ContentType.CALENDAR_EVENT,
                content_id=series.id,
                subject_type=SubjectType.USER,
                subject_id=access.owner_id,
                role=ContentRole.VIEWER,
                added_by_user_id=access.member_id,
            )
        )
        await session.commit()

        for event_id in (_day(series, 2), edited.id):
            assert (await _open(access, access.owner_id, event_id)).id == str(edited.id)

    async def test_a_block_on_the_series_closes_its_edited_day_to_a_guest(
        self, session, access
    ) -> None:
        series = await _series(session, access)
        edited = await _edited_day(session, access, series, 2)
        session.add(EventAttendee(event_id=edited.id, user_id=access.peer_id))
        await session.commit()
        await _block_on_event(session, access, series.id, access.peer_id)

        for event_id in (series.id, _day(series, 3), _day(series, 2), edited.id):
            assert await _refusal(access, access.peer_id, event_id) == Code.PERMISSION_DENIED

    async def test_a_block_on_one_day_closes_that_day_alone(self, session, access) -> None:
        series = await _series(session, access)
        edited = await _edited_day(session, access, series, 2)
        session.add(EventAttendee(event_id=edited.id, user_id=access.peer_id))
        await session.commit()
        await _block_on_event(session, access, edited.id, access.peer_id)

        for event_id in (_day(series, 2), edited.id):
            assert await _refusal(access, access.peer_id, event_id) == Code.PERMISSION_DENIED
        assert (await _open(access, access.peer_id, _day(series, 3))).id == _day(series, 3)


class TestActingOnASeriesThroughOneDay:
    """Every other call that takes an expanded day's id acts on the series it belongs to."""

    async def test_guests_answer_join_and_leave_the_series(
        self, session, access, buffer, monkeypatch
    ) -> None:
        monkeypatch.setattr(attendee_operations, "emit_notification", AsyncMock())
        series = await _series(session, access)
        service = _service(buffer)
        target = {"event_id": _day(series, 3), "organization_id": str(access.org_id)}
        newcomer = str(access.owner_id)

        async def as_user(user_id, handler, request):
            return await call_rpc(handler, request, user_id=user_id, organization_id=access.org_id)

        await as_user(
            access.peer_id,
            service.update_attendee_status,
            UpdateAttendeeStatusRequest(**target, status=ProtoAttendeeStatus.ACCEPTED),
        )
        await as_user(
            access.member_id,
            service.add_attendees,
            AddAttendeesRequest(**target, user_ids=[newcomer], role=ProtoAttendeeRole.REQUIRED),
        )
        await as_user(
            access.member_id,
            service.update_attendee_role,
            UpdateAttendeeRoleRequest(**target, user_id=newcomer, role=ProtoAttendeeRole.OPTIONAL),
        )

        for days in (3, 4):
            day = await _open(access, access.member_id, _day(series, days))
            assert _answers(day)[str(access.peer_id)] == ProtoAttendeeStatus.ACCEPTED
            roles = {attendee.id: attendee.role for attendee in day.attendees}
            assert roles[newcomer] == ProtoAttendeeRole.OPTIONAL

        await as_user(
            access.member_id,
            service.remove_attendees,
            RemoveAttendeesRequest(**target, user_ids=[newcomer]),
        )
        assert newcomer not in _answers(await _open(access, access.member_id, _day(series, 4)))

    async def test_activity_and_export_read_the_series(self, session, access) -> None:
        series = await _series(session, access)
        service = _service()
        target = {"event_id": _day(series, 3), "organization_id": str(access.org_id)}

        activities = await call_rpc(
            service.list_event_activities,
            ListEventActivitiesRequest(**target),
            user_id=access.peer_id,
            organization_id=access.org_id,
        )
        export = await call_rpc(
            service.export_event,
            ExportEventRequest(**target),
            user_id=access.peer_id,
            organization_id=access.org_id,
        )

        assert list(activities.activities) == []
        assert b"RRULE:FREQ=DAILY" in export.content
