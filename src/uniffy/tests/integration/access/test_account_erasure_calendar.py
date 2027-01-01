"""What account erasure does to calendars, events and connected accounts, on real rows."""

from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock, patch
from urllib.parse import parse_qs, urlsplit
from uuid import UUID

import pytest
import pytest_asyncio
from sqlalchemy import delete, func, select, update

from uniffy.core.audit.actions import Action
from uniffy.core.jobs import JobEnqueueOutcome, JobEnqueueResult
from uniffy.core.models.audit.event import AuditEvent
from uniffy.core.models.bookmarks.bookmark import Bookmark
from uniffy.core.models.calendar.activity import EventActivity
from uniffy.core.models.calendar.attendee import EventAttendee
from uniffy.core.models.calendar.calendar import Calendar
from uniffy.core.models.calendar.connection import (
    CalendarConnection,
    CalendarConnectionAttempt,
    CalendarProvider,
    ConnectedCalendar,
    ConnectionStatus,
)
from uniffy.core.models.calendar.event import CalendarEvent
from uniffy.core.models.calendar.link import CalendarEventLink
from uniffy.core.models.calendar.reminder import EventReminder
from uniffy.core.models.calendar.subscription import CalendarSubscription
from uniffy.core.models.comments.comment import Comment
from uniffy.core.models.comments.comment_reaction import CommentReaction
from uniffy.core.models.files.attachment import Attachment
from uniffy.core.models.files.file import File
from uniffy.core.models.login.organization import Organization
from uniffy.core.models.login.user import User
from uniffy.core.models.notifications.email_delivery import NotificationEmailDelivery
from uniffy.core.models.permissions.content_access_request import ContentAccessRequest
from uniffy.core.models.permissions.content_member import ContentMember
from uniffy.core.models.realtime.yjs_snapshot import RealtimeYjsSnapshot
from uniffy.core.models.shared import AttendeeRole, AttendeeStatus
from uniffy.core.realtime.buffer import UpdateBuffer
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import (
    AccessMode,
    CalendarType,
    ContentRole,
    ContentType,
    RecurrencePattern,
    SubjectType,
    generate_id,
)
from uniffy.core.users.erasure import ERASURE_AUDIT_REASON, ErasureScope, ErasureServices
from uniffy.domains.scheduling.calendar.calendars.operations import CalendarOperations
from uniffy.domains.scheduling.calendar.connections import cleanup as cleanup_module
from uniffy.domains.scheduling.calendar.connections import oauth as oauth_module
from uniffy.domains.scheduling.calendar.connections import outbox as outbox_module
from uniffy.domains.scheduling.calendar.connections import run as run_module
from uniffy.domains.scheduling.calendar.connections.cleanup import CleanupStatus
from uniffy.domains.scheduling.calendar.connections.departure import ConnectionDeparture
from uniffy.domains.scheduling.calendar.connections.discovery import run_discovery
from uniffy.domains.scheduling.calendar.connections.oauth import (
    complete_connection,
    start_connection,
)
from uniffy.domains.scheduling.calendar.connections.providers import base as provider_base
from uniffy.domains.scheduling.calendar.connections.run import run_sync
from uniffy.domains.scheduling.calendar.erasure import erase_calendar_content
from uniffy.domains.scheduling.calendar.events import departure as departure_module
from uniffy.domains.scheduling.calendar.events.operations import CalendarEventOperations
from uniffy.domains.scheduling.calendar.jobs import lifecycle as lifecycle_jobs
from uniffy.domains.scheduling.calendar.jobs.contracts import (
    CLEANUP_CALENDAR_CONNECTION,
    COMPLETE_CALENDAR_CONNECTION,
)
from uniffy.domains.scheduling.calendar.mail.outbox import CalendarMailKind, read_event_mail
from uniffy.domains.scheduling.calendar.queries import ensure_default_calendar
from uniffy.tests.fakes.calendar_providers import FakeProviders
from uniffy.tests.integration.access.recording_search import (
    RecordingSearchEngine,
    recording_indexer,
)
from uniffy.tests.integration.access.recording_storage import RecordingStorage

pytestmark = pytest.mark.asyncio(loop_scope="session")

_SOON = (datetime.now(UTC) + timedelta(days=3)).replace(microsecond=0)
_LONG_AGO = _SOON - timedelta(days=60)


def _calendar(access, owner_id: UUID, name: str, **fields) -> Calendar:
    fields.setdefault("access_mode", AccessMode.OWNER_ONLY)
    return Calendar(organization_id=access.org_id, owner_id=owner_id, name=name, **fields)


def _event(
    calendar: Calendar, organizer_id: UUID, title: str, *, start: datetime = _SOON, **fields
) -> CalendarEvent:
    fields.setdefault("access_mode", AccessMode.OWNER_ONLY)
    return CalendarEvent(
        organization_id=calendar.organization_id,
        organizer_id=organizer_id,
        calendar_id=calendar.id,
        title=title,
        start_time=start,
        end_time=start + timedelta(hours=1),
        **fields,
    )


def _attendees(event: CalendarEvent, *invited: UUID) -> list[EventAttendee]:
    """The organizer's own row, as creating an event writes it, and one per invitee."""
    return [
        EventAttendee(
            event_id=event.id,
            user_id=event.organizer_id,
            status=AttendeeStatus.ACCEPTED,
            role=AttendeeRole.ORGANIZER,
        ),
        *(EventAttendee(event_id=event.id, user_id=user_id) for user_id in invited),
    ]


def _grant(
    access, content_type: ContentType, content_id: UUID, subject_id: UUID, role: ContentRole
) -> ContentMember:
    return ContentMember(
        organization_id=access.org_id,
        content_type=content_type,
        content_id=content_id,
        subject_type=SubjectType.USER,
        subject_id=subject_id,
        role=role,
        added_by_user_id=access.member_id,
    )


@pytest_asyncio.fixture(loop_scope="session")
async def world(session, access) -> AsyncIterator[NS]:
    """A recording search engine and storage, and what the erasers would tell other people."""
    engine = RecordingSearchEngine()
    storage = RecordingStorage()
    told = AsyncMock()
    services = ErasureServices(search_indexer=recording_indexer(engine), storage=storage)
    with patch.object(departure_module, "emit_notification", told):
        try:
            yield NS(engine=engine, storage=storage, services=services, told=told)
        finally:
            await session.rollback()
            await session.execute(
                delete(NotificationEmailDelivery).where(
                    NotificationEmailDelivery.organization_id.in_(access.org_ids)
                )
            )
            attached = select(Attachment.file_id).where(
                Attachment.organization_id.in_(access.org_ids)
            )
            file_ids = (await session.scalars(attached)).all()
            await session.execute(
                delete(Attachment).where(Attachment.organization_id.in_(access.org_ids))
            )
            await session.execute(delete(File).where(File.id.in_(file_ids)))
            await session.commit()


async def _seed(session, *rows) -> None:
    for row in rows:
        session.add(row)
        await session.flush()
    await session.commit()


async def _index(session, world: NS, *rows: Calendar | CalendarEvent) -> None:
    indexer = world.services.search_indexer
    for row in rows:
        if isinstance(row, Calendar):
            await CalendarOperations(session, indexer)._index_for_search(row)
        else:
            await CalendarEventOperations(session, indexer, UpdateBuffer())._index_for_search(row)
    await session.commit()


async def _erase(
    session,
    access,
    world: NS,
    *,
    user_id: UUID | None = None,
    continues: bool = True,
    membership_ended: bool = False,
) -> None:
    """The account is inactive long before its content is settled."""
    user_id = user_id or access.member_id
    organization_id = access.other_org_id if user_id == access.outsider_id else access.org_id
    await session.execute(update(User).where(User.id == user_id).values(is_active=False))
    await session.commit()
    await erase_calendar_content(
        session,
        ErasureScope(
            user_id=user_id,
            organization_id=organization_id,
            organization_continues=continues,
            delete_authored_content=False,
            membership_ended=membership_ended,
        ),
        world.services,
    )
    await session.rollback()


async def _fresh(session, model, row_id: UUID):
    return await session.scalar(
        select(model).where(model.id == row_id).execution_options(populate_existing=True)
    )


async def _attendee_ids(session, event_id: UUID) -> dict[UUID, AttendeeRole]:
    rows = await session.execute(
        select(EventAttendee.user_id, EventAttendee.role).where(EventAttendee.event_id == event_id)
    )
    return dict(rows.all())


async def _cancellations(session, access) -> dict[UUID, set[UUID]]:
    """Staged cancellation mail as event -> recipients; every row must be unattributed."""
    rows = (
        await session.execute(
            select(NotificationEmailDelivery)
            .where(NotificationEmailDelivery.organization_id.in_(access.org_ids))
            .execution_options(populate_existing=True)
        )
    ).scalars()
    staged: dict[UUID, set[UUID]] = {}
    for row in rows:
        request = read_event_mail(row)
        assert request.kind is CalendarMailKind.CANCELLATION
        assert request.withdrawal is not None
        assert row.actor_id is None
        staged.setdefault(row.content_id, set()).add(row.user_id)
    return staged


async def _owned_elsewhere(session, access) -> tuple[int, int]:
    """Calendars and events held by anyone but the member."""
    calendars = await session.scalar(
        select(func.count())
        .select_from(Calendar)
        .where(Calendar.organization_id == access.org_id, Calendar.owner_id != access.member_id)
    )
    events = await session.scalar(
        select(func.count())
        .select_from(CalendarEvent)
        .where(
            CalendarEvent.organization_id == access.org_id,
            CalendarEvent.organizer_id != access.member_id,
        )
    )
    return calendars, events


async def _erasure_audits(session, access, resource_id: UUID) -> list[Action]:
    rows = await session.execute(
        select(AuditEvent.action, AuditEvent.details).where(
            AuditEvent.organization_id == access.org_id, AuditEvent.resource_id == resource_id
        )
    )
    return [
        action for action, details in rows.all() if details.get("reason") == ERASURE_AUDIT_REASON
    ]


class TestPrivateCalendars:
    async def test_a_private_calendar_goes_with_its_events_and_every_copy_of_them(
        self, session, access, world
    ) -> None:
        calendar = _calendar(access, access.member_id, "Side project")
        await _seed(session, calendar)
        event = _event(calendar, access.member_id, "Solo planning")
        file = File(
            organization_id=access.org_id,
            owner_id=access.member_id,
            access_mode=AccessMode.OWNER_ONLY,
            filename="agenda.pdf",
            original_filename="agenda.pdf",
            mime_type="application/pdf",
            size_bytes=10,
            storage_key=f"itdb/{generate_id().hex}",
            storage_bucket="itdb",
        )
        await _seed(session, event, file)
        await _seed(
            session,
            *_attendees(event),
            EventReminder(
                event_id=event.id,
                user_id=access.member_id,
                minutes_before=10,
                scheduled_at=_SOON - timedelta(minutes=10),
            ),
            EventActivity(event_id=event.id, actor_id=access.member_id, action="created"),
            RealtimeYjsSnapshot(
                content_type=ContentType.CALENDAR_EVENT,
                content_id=event.id,
                organization_id=access.org_id,
                state_vector=b"",
                updates=b"",
            ),
            Attachment(
                organization_id=access.org_id,
                file_id=file.id,
                source_file_id=file.id,
                content_type=ContentType.CALENDAR_EVENT,
                content_id=event.id,
                attached_by_user_id=access.member_id,
            ),
        )
        await _index(session, world, calendar, event)
        calendar_id, event_id, file_id, file_key = calendar.id, event.id, file.id, file.storage_key
        elsewhere = await _owned_elsewhere(session, access)

        await _erase(session, access, world)

        assert await _fresh(session, Calendar, calendar_id) is None
        assert await _fresh(session, CalendarEvent, event_id) is None
        assert await _fresh(session, File, file_id) is None
        attachments = await session.scalar(
            select(func.count()).select_from(Attachment).where(Attachment.content_id == event_id)
        )
        snapshots = await session.scalar(
            select(func.count())
            .select_from(RealtimeYjsSnapshot)
            .where(RealtimeYjsSnapshot.content_id == event_id)
        )
        dependents = [
            await session.scalar(
                select(func.count()).select_from(model).where(model.event_id == event_id)
            )
            for model in (EventAttendee, EventReminder, EventActivity)
        ]
        assert (attachments, snapshots, dependents) == (0, 0, [0, 0, 0])
        assert file_key in world.storage.deleted
        assert world.engine.indexed(ContentType.CALENDAR, calendar_id) is None
        assert world.engine.indexed(ContentType.CALENDAR_EVENT, event_id) is None
        # Nobody had access, so nobody inherits anything and nobody is told.
        assert await _owned_elsewhere(session, access) == elsewhere
        assert await _cancellations(session, access) == {}
        world.told.assert_not_awaited()
        assert await _erasure_audits(session, access, event_id) == [
            Action.CALENDAR_EVENT_PERMANENTLY_DELETED
        ]
        assert await _erasure_audits(session, access, calendar_id) == [Action.CALENDAR_DELETED]

    async def test_trashed_calendars_and_events_are_destroyed(self, session, access, world) -> None:
        trashed_calendar = _calendar(
            access, access.member_id, "Old", is_deleted=True, deleted_at=datetime.now(UTC)
        )
        peers = _calendar(access, access.peer_id, "Team", access_mode=AccessMode.OPEN_TO_ORG)
        await _seed(session, trashed_calendar, peers)
        buried = _event(trashed_calendar, access.member_id, "Buried", is_deleted=True)
        trashed = _event(peers, access.member_id, "Called off", is_deleted=True)
        await _seed(session, buried, trashed)
        await _seed(session, *_attendees(trashed, access.peer_id))
        ids = (trashed_calendar.id, buried.id, trashed.id)

        await _erase(session, access, world)

        assert await _fresh(session, Calendar, ids[0]) is None
        assert await _fresh(session, CalendarEvent, ids[1]) is None
        assert await _fresh(session, CalendarEvent, ids[2]) is None
        assert await _cancellations(session, access) == {}

    async def test_a_feed_subscription_goes_with_its_calendar_and_mirrored_events(
        self, session, access, world
    ) -> None:
        calendar = _calendar(
            access, access.member_id, "Holidays", calendar_type=CalendarType.SUBSCRIBED
        )
        await _seed(session, calendar)
        subscription = CalendarSubscription(
            organization_id=access.org_id,
            owner_id=access.member_id,
            calendar_id=calendar.id,
            url_encrypted="sealed",
            url_digest=generate_id().hex,
            url_host="feeds.example.com",
            next_refresh_at=datetime.now(UTC) + timedelta(hours=1),
        )
        mirrored = _event(calendar, access.member_id, "Bank holiday", ical_uid="holiday-1@feeds")
        await _seed(session, subscription, mirrored)
        await _index(session, world, calendar, mirrored)
        calendar_id, subscription_id, event_id = calendar.id, subscription.id, mirrored.id

        await _erase(session, access, world)

        assert await _fresh(session, CalendarSubscription, subscription_id) is None
        assert await _fresh(session, Calendar, calendar_id) is None
        assert await _fresh(session, CalendarEvent, event_id) is None
        assert world.engine.indexed(ContentType.CALENDAR_EVENT, event_id) is None
        assert world.engine.indexed(ContentType.CALENDAR, calendar_id) is None


class TestSharedCalendars:
    async def test_a_shared_calendar_passes_with_its_events_to_someone_who_already_had_it(
        self, session, access, world
    ) -> None:
        calendar = _calendar(
            access, access.member_id, "Release train", access_mode=AccessMode.EXPLICIT_MEMBERS
        )
        await _seed(session, calendar)
        solo = _event(calendar, access.member_id, "Code freeze")
        attended = _event(calendar, access.member_id, "Go or no go")
        await _seed(session, solo, attended)
        await _seed(
            session,
            _grant(access, ContentType.CALENDAR, calendar.id, access.peer_id, ContentRole.ADMIN),
            *_attendees(solo),
            *_attendees(attended, access.admin_id),
        )
        await _index(session, world, calendar, solo, attended)
        calendar_id, solo_id, attended_id = calendar.id, solo.id, attended.id

        await _erase(session, access, world)

        assert (await _fresh(session, Calendar, calendar_id)).owner_id == access.peer_id
        for event_id in (solo_id, attended_id):
            kept = await _fresh(session, CalendarEvent, event_id)
            assert (kept.organizer_id, kept.calendar_id) == (access.peer_id, calendar_id)
            assert world.engine.indexed(ContentType.CALENDAR_EVENT, event_id)["owner_id"] == str(
                access.peer_id
            )
        assert await _attendee_ids(session, solo_id) == {access.peer_id: AttendeeRole.ORGANIZER}
        assert await _attendee_ids(session, attended_id) == {
            access.peer_id: AttendeeRole.ORGANIZER,
            access.admin_id: AttendeeRole.REQUIRED,
        }
        transfers = (
            await session.execute(
                select(AuditEvent.resource_id, AuditEvent.details).where(
                    AuditEvent.organization_id == access.org_id,
                    AuditEvent.action == Action.PERMISSIONS_OWNERSHIP_TRANSFERRED,
                    AuditEvent.resource_id.in_([calendar_id, solo_id, attended_id]),
                )
            )
        ).all()
        assert {row.resource_id for row in transfers} == {calendar_id, solo_id, attended_id}
        assert {row.details["new_owner_id"] for row in transfers} == {str(access.peer_id)}
        # A meeting that goes on needs no cancellation.
        assert await _cancellations(session, access) == {}
        world.told.assert_not_awaited()

    async def test_an_event_on_a_colleagues_calendar_passes_to_that_colleague(
        self, session, access, world
    ) -> None:
        calendar = _calendar(access, access.peer_id, "Peer planning")
        await _seed(session, calendar)
        kept = _event(calendar, access.member_id, "Roadmap")
        shut_out = _event(calendar, access.member_id, "Surprise party")
        await _seed(session, kept, shut_out)
        await _seed(
            session,
            _grant(access, ContentType.CALENDAR, calendar.id, access.member_id, ContentRole.EDITOR),
            # The calendar's owner is blocked on this one, so they cannot inherit it.
            _grant(
                access, ContentType.CALENDAR_EVENT, shut_out.id, access.peer_id, ContentRole.BLOCKED
            ),
            *_attendees(kept, access.admin_id),
            *_attendees(shut_out, access.admin_id),
        )
        kept_id, shut_out_id = kept.id, shut_out.id

        await _erase(session, access, world)

        assert (await _fresh(session, CalendarEvent, kept_id)).organizer_id == access.peer_id
        assert await _fresh(session, CalendarEvent, shut_out_id) is None
        assert await _cancellations(session, access) == {shut_out_id: {access.admin_id}}

    async def test_a_colleagues_event_on_a_calendar_that_goes_moves_to_their_own(
        self, session, access, world
    ) -> None:
        home = await ensure_default_calendar(session, access.org_id, access.peer_id)
        home_id = home.id
        default = _calendar(access, access.member_id, "My Calendar", is_default=True)
        await _seed(session, default)
        filed = _event(default, access.peer_id, "Booked for the member")
        await _seed(session, filed)
        await _seed(
            session,
            _grant(access, ContentType.CALENDAR, default.id, access.peer_id, ContentRole.EDITOR),
            *_attendees(filed, access.member_id),
        )
        default_id, filed_id = default.id, filed.id

        await _erase(session, access, world)

        # A default calendar never changes hands, even though the peer could reach it.
        assert await _fresh(session, Calendar, default_id) is None
        moved = await _fresh(session, CalendarEvent, filed_id)
        assert (moved.calendar_id, moved.organizer_id) == (home_id, access.peer_id)
        assert await _attendee_ids(session, filed_id) == {access.peer_id: AttendeeRole.ORGANIZER}


async def _colleagues_events(session, access) -> NS:
    """The peer's series on the member's default calendar, and the member's event on the peer's."""
    default = _calendar(access, access.member_id, "My Calendar", is_default=True)
    peers = _calendar(access, access.peer_id, "Peer planning")
    await _seed(session, default, peers)
    filed = _event(
        default,
        access.peer_id,
        "Booked for the member",
        recurrence_pattern=RecurrencePattern.WEEKLY,
        recurrence_config={"interval": 1},
    )
    called = _event(peers, access.member_id, "Roadmap")
    await _seed(session, filed, called)
    await _seed(session, *_attendees(filed, access.member_id), *_attendees(called, access.peer_id))
    return NS(default=default.id, peers=peers.id, filed=filed.id, called=called.id)


async def _default_calendar_id(session, access, owner_id: UUID) -> UUID | None:
    return await session.scalar(
        select(Calendar.id).where(
            Calendar.organization_id == access.org_id,
            Calendar.owner_id == owner_id,
            Calendar.is_default.is_(True),
        )
    )


class TestColleaguesWhoMayReturn:
    async def test_a_locked_colleague_keeps_their_series_and_gains_the_event_on_their_calendar(
        self, session, access, world
    ) -> None:
        ids = await _colleagues_events(session, access)
        # Deactivated, or in their own grace period: locked, with nothing erased yet.
        await session.execute(update(User).where(User.id == access.peer_id).values(is_active=False))
        await session.commit()
        assert await _default_calendar_id(session, access, access.peer_id) is None

        await _erase(session, access, world)

        assert await _fresh(session, Calendar, ids.default) is None
        # The peer never opened their calendar, so the series gets the default one made for it.
        home_id = await _default_calendar_id(session, access, access.peer_id)
        moved = await _fresh(session, CalendarEvent, ids.filed)
        assert home_id is not None
        assert (moved.calendar_id, moved.organizer_id) == (home_id, access.peer_id)
        kept = await _fresh(session, CalendarEvent, ids.called)
        assert (kept.calendar_id, kept.organizer_id) == (ids.peers, access.peer_id)
        assert await _cancellations(session, access) == {}

    @pytest.mark.parametrize(
        "closed",
        [{"is_suspended": True}, {"deleted_at": _LONG_AGO}],
        ids=["suspended", "deleted"],
    )
    async def test_colleagues_keep_their_events_while_the_organization_is_closed(
        self, session, access, world, closed: dict
    ) -> None:
        ids = await _colleagues_events(session, access)
        home = await ensure_default_calendar(session, access.org_id, access.peer_id)
        home_id = home.id
        await session.execute(
            update(Organization).where(Organization.id == access.org_id).values(**closed)
        )
        await session.commit()

        await _erase(session, access, world)

        moved = await _fresh(session, CalendarEvent, ids.filed)
        assert (moved.calendar_id, moved.organizer_id) == (home_id, access.peer_id)
        kept = await _fresh(session, CalendarEvent, ids.called)
        assert (kept.calendar_id, kept.organizer_id) == (ids.peers, access.peer_id)

    async def test_a_colleague_who_cannot_return_leaves_nothing_to_keep(
        self, session, access, world
    ) -> None:
        ids = await _colleagues_events(session, access)
        await session.execute(
            update(User)
            .where(User.id == access.peer_id)
            .values(is_active=False, erased_at=datetime.now(UTC))
        )
        await session.commit()

        await _erase(session, access, world)

        assert await _fresh(session, CalendarEvent, ids.filed) is None
        assert await _fresh(session, CalendarEvent, ids.called) is None
        assert await _default_calendar_id(session, access, access.peer_id) is None


class TestWhatOthersLeftOnDestroyedEvents:
    async def test_their_comments_bookmarks_and_access_requests_go_with_the_event(
        self, session, access, world
    ) -> None:
        default = _calendar(access, access.member_id, "My Calendar", is_default=True)
        peers = _calendar(access, access.peer_id, "Peer own")
        await _seed(session, default, peers)
        doomed = _event(default, access.member_id, "Kickoff")
        staying = _event(peers, access.peer_id, "Design review")
        await _seed(session, doomed, staying)
        await _seed(session, *_attendees(doomed, access.peer_id), *_attendees(staying))

        def comment(event: CalendarEvent, author_id: UUID, **fields) -> Comment:
            return Comment(
                organization_id=access.org_id,
                content_type=ContentType.CALENDAR_EVENT,
                content_id=event.id,
                author_id=author_id,
                body="see you there",
                **fields,
            )

        def references(content_type: ContentType, content_id: UUID) -> list:
            urn = build_content_urn(content_type, content_id)
            return [
                Bookmark(
                    user_id=access.peer_id,
                    organization_id=access.org_id,
                    urn=urn,
                    content_type=content_type,
                ),
                ContentAccessRequest(
                    organization_id=access.org_id,
                    requester_id=access.admin_id,
                    requested_urn=urn,
                    original_content_type=content_type,
                    original_content_id=content_id,
                    canonical_content_type=content_type,
                    canonical_content_id=content_id,
                ),
            ]

        asked = comment(doomed, access.peer_id)
        await _seed(session, asked, comment(staying, access.admin_id))
        await _seed(
            session,
            comment(doomed, access.admin_id, parent_comment_id=asked.id),
            CommentReaction(comment_id=asked.id, user_id=access.admin_id, emoji="ok"),
            *references(ContentType.CALENDAR_EVENT, doomed.id),
            *references(ContentType.CALENDAR, default.id),
            *references(ContentType.CALENDAR_EVENT, staying.id),
        )
        doomed_id, staying_id, asked_id = doomed.id, staying.id, asked.id
        staying_urn = build_content_urn(ContentType.CALENDAR_EVENT, staying_id)

        await _erase(session, access, world)

        assert await _fresh(session, CalendarEvent, doomed_id) is None
        comments = await session.scalars(
            select(Comment.content_id).where(Comment.organization_id == access.org_id)
        )
        assert comments.all() == [staying_id]
        reactions = await session.scalar(
            select(func.count())
            .select_from(CommentReaction)
            .where(CommentReaction.comment_id == asked_id)
        )
        assert reactions == 0
        bookmarks = await session.scalars(
            select(Bookmark.urn).where(Bookmark.organization_id == access.org_id)
        )
        requests = await session.scalars(
            select(ContentAccessRequest.requested_urn).where(
                ContentAccessRequest.organization_id == access.org_id
            )
        )
        assert (bookmarks.all(), requests.all()) == ([staying_urn], [staying_urn])


class TestMeetingsThatEnd:
    async def test_attendees_of_an_upcoming_meeting_are_told_before_it_goes(
        self, session, access, world
    ) -> None:
        default = _calendar(access, access.member_id, "My Calendar", is_default=True)
        await _seed(session, default)
        upcoming = _event(default, access.member_id, "Kickoff")
        held = _event(default, access.member_id, "Retro", start=_LONG_AGO)
        series = _event(
            default,
            access.member_id,
            "Weekly sync",
            start=_LONG_AGO,
            recurrence_pattern=RecurrencePattern.WEEKLY,
            recurrence_config={"interval": 1},
        )
        ended = _event(
            default,
            access.member_id,
            "Old standup",
            start=_LONG_AGO,
            recurrence_pattern=RecurrencePattern.WEEKLY,
            recurrence_config={
                "interval": 1,
                "end_date": (_LONG_AGO + timedelta(days=15)).isoformat(),
            },
        )
        alone = _event(default, access.member_id, "Focus")
        events = (upcoming, held, series, ended, alone)
        await _seed(session, *events)
        await _seed(
            session,
            *(row for event in events[:4] for row in _attendees(event, access.peer_id)),
            *_attendees(alone),
        )
        names = ("upcoming", "held", "series", "ended", "alone")
        ids = NS(**{name: event.id for name, event in zip(names, events, strict=True)})

        await _erase(session, access, world)

        for event_id in vars(ids).values():
            assert await _fresh(session, CalendarEvent, event_id) is None
        assert await _cancellations(session, access) == {
            ids.upcoming: {access.peer_id},
            ids.series: {access.peer_id},
        }
        notices = [call.args[0] for call in world.told.await_args_list]
        assert sorted(notice.title for notice in notices) == [
            "Cancelled: Kickoff",
            "Cancelled: Weekly sync",
        ]
        for notice in notices:
            # Unattributed and unlinked: the organizer is erased and the event is gone.
            assert (notice.actor_id, notice.source_urn) == (None, None)
            assert notice.target_user_ids == [access.peer_id]

    async def test_leaving_other_peoples_events_updates_their_search_documents(
        self, session, access, world
    ) -> None:
        calendar = _calendar(access, access.peer_id, "Peer own")
        await _seed(session, calendar)
        meeting = _event(calendar, access.peer_id, "Design review")
        await _seed(session, meeting)
        await _seed(session, *_attendees(meeting, access.member_id, access.admin_id))
        await _index(session, world, meeting)
        meeting_id = meeting.id
        invited = world.engine.indexed(ContentType.CALENDAR_EVENT, meeting_id)["attendee_user_ids"]
        assert str(access.member_id) in invited

        await _erase(session, access, world)

        assert set(await _attendee_ids(session, meeting_id)) == {access.peer_id, access.admin_id}
        document = world.engine.indexed(ContentType.CALENDAR_EVENT, meeting_id)
        assert sorted(document["attendee_user_ids"]) == sorted([
            str(access.peer_id),
            str(access.admin_id),
        ])
        assert (await _fresh(session, CalendarEvent, meeting_id)).organizer_id == access.peer_id


class TestWholeOrganization:
    async def test_nothing_survives_in_an_organization_that_does_not_continue(
        self, session, access, world
    ) -> None:
        default = Calendar(
            organization_id=access.other_org_id,
            owner_id=access.outsider_id,
            name="My Calendar",
            is_default=True,
            access_mode=AccessMode.OWNER_ONLY,
        )
        shared = Calendar(
            organization_id=access.other_org_id,
            owner_id=access.outsider_id,
            name="Everyone",
            access_mode=AccessMode.OPEN_TO_ORG,
            baseline_role=ContentRole.VIEWER,
        )
        await _seed(session, default, shared)
        events = [
            _event(default, access.outsider_id, "Private"),
            _event(shared, access.outsider_id, "All hands"),
        ]
        await _seed(session, *events)
        await _seed(session, *(row for event in events for row in _attendees(event)))
        ids = [default.id, shared.id, *(event.id for event in events)]

        await _erase(session, access, world, user_id=access.outsider_id, continues=False)

        assert await _fresh(session, Calendar, ids[0]) is None
        assert await _fresh(session, Calendar, ids[1]) is None
        assert await _fresh(session, CalendarEvent, ids[2]) is None
        assert await _fresh(session, CalendarEvent, ids[3]) is None
        assert await _cancellations(session, access) == {}
        world.told.assert_not_awaited()

    async def test_a_second_run_changes_nothing(self, session, access, world) -> None:
        default = _calendar(access, access.member_id, "My Calendar", is_default=True)
        shared = _calendar(
            access, access.member_id, "Shared", access_mode=AccessMode.EXPLICIT_MEMBERS
        )
        await _seed(session, default, shared)
        upcoming = _event(default, access.member_id, "Kickoff")
        kept = _event(shared, access.member_id, "Planning")
        await _seed(session, upcoming, kept)
        await _seed(
            session,
            _grant(access, ContentType.CALENDAR, shared.id, access.peer_id, ContentRole.VIEWER),
            *_attendees(upcoming, access.peer_id),
            *_attendees(kept, access.admin_id),
        )

        async def state() -> tuple:
            calendars = await session.execute(
                select(Calendar.id, Calendar.owner_id)
                .where(Calendar.organization_id == access.org_id)
                .order_by(Calendar.id)
            )
            events = await session.execute(
                select(CalendarEvent.id, CalendarEvent.organizer_id, CalendarEvent.calendar_id)
                .where(CalendarEvent.organization_id == access.org_id)
                .order_by(CalendarEvent.id)
            )
            invited = await session.execute(
                select(EventAttendee.event_id, EventAttendee.user_id, EventAttendee.role)
                .join(CalendarEvent, CalendarEvent.id == EventAttendee.event_id)
                .where(CalendarEvent.organization_id == access.org_id)
                .order_by(EventAttendee.event_id, EventAttendee.user_id)
            )
            audits = await session.scalar(
                select(func.count())
                .select_from(AuditEvent)
                .where(AuditEvent.organization_id == access.org_id)
            )
            mail = await session.scalar(
                select(func.count())
                .select_from(NotificationEmailDelivery)
                .where(NotificationEmailDelivery.organization_id == access.org_id)
            )
            return calendars.all(), events.all(), invited.all(), audits, mail

        await _erase(session, access, world)
        settled = await state()
        told_once = world.told.await_count

        await _erase(session, access, world)

        assert await state() == settled
        assert world.told.await_count == told_once == 1
        owners = {owner_id for _, owner_id in settled[0]}
        assert access.member_id not in owners


_CONFIRMED = "confirmed"
_LOST = "worker lost"
_GOOGLE_START = _SOON.replace(hour=7, minute=0, second=0)


def _google_event(event_id: str, title: str, **extra) -> dict:
    return {
        "id": event_id,
        "status": _CONFIRMED,
        "summary": title,
        "start": {"dateTime": _GOOGLE_START.isoformat().replace("+00:00", "Z")},
        "end": {"dateTime": (_GOOGLE_START + timedelta(hours=1)).isoformat().replace("+00:00", "Z")},
        **extra,
    }


def _graph_event(event_id: str, title: str, **extra) -> dict:
    return {
        "id": event_id,
        "subject": title,
        "start": {
            "dateTime": _GOOGLE_START.strftime("%Y-%m-%dT%H:%M:%S.0000000"),
            "timeZone": "UTC",
        },
        "end": {
            "dateTime": (_GOOGLE_START + timedelta(hours=1)).strftime("%Y-%m-%dT%H:%M:%S.0000000"),
            "timeZone": "UTC",
        },
        "isAllDay": False,
        "isCancelled": False,
        "type": "singleInstance",
        "showAs": "busy",
        "sensitivity": "normal",
        **extra,
    }


@pytest.fixture
def providers(monkeypatch) -> NS:
    """In-memory Google and Microsoft, with the sign-in job run inline and cleanup jobs kept."""
    fakes = FakeProviders()
    monkeypatch.setattr(provider_base, "TRANSPORT_FACTORY", fakes.transport)
    for name, value in {
        "UNIFFY_GOOGLE_CALENDAR_CLIENT_ID": "google-client",
        "UNIFFY_GOOGLE_CALENDAR_CLIENT_SECRET": "google-secret",
        "UNIFFY_MICROSOFT_CALENDAR_CLIENT_ID": "microsoft-client",
        "UNIFFY_MICROSOFT_CALENDAR_CLIENT_SECRET": "microsoft-secret",
        "UNIFFY_MICROSOFT_CALENDAR_TENANT": "common",
        "UNIFFY_CALENDAR_PUSH_BASE_URL": "",
        "UNIFFY_BASE_URL": "http://localhost:5173",
    }.items():
        monkeypatch.setenv(name, value)
    cleanups: list[tuple] = []

    async def complete(ref, *args, **kwargs):
        assert ref == COMPLETE_CALENDAR_CONNECTION
        return await lifecycle_jobs.complete_calendar_connection({}, *args)

    async def keep_cleanup(ref, *args, **kwargs):
        assert ref == CLEANUP_CALENDAR_CONNECTION
        cleanups.append(args)
        return JobEnqueueResult(job=None, outcome=JobEnqueueOutcome.ENQUEUED)

    monkeypatch.setattr(oauth_module, "run_job_and_wait", complete)
    monkeypatch.setattr(cleanup_module, "enqueue_job_reconnecting", keep_cleanup)
    monkeypatch.setattr(lifecycle_jobs, "enqueue_job_reconnecting", AsyncMock())
    monkeypatch.setattr(run_module, "publish_content_changed", AsyncMock())
    monkeypatch.setattr(outbox_module, "enqueue_job_reconnecting", AsyncMock())
    return NS(fakes=fakes, google=fakes.google, graph=fakes.graph, cleanups=cleanups)


async def _connect(session, access, providers: NS, provider: CalendarProvider, user_id: UUID) -> NS:
    """Sign in and discover the primary calendar."""
    url = await start_connection(
        session, user_id, access.org_id, provider, reconnect_connection_id=None, return_path="/"
    )
    state = parse_qs(urlsplit(url).query)["state"][0]
    fake = providers.google if provider == CalendarProvider.GOOGLE else providers.graph
    code = f"code-{generate_id().hex[:8]}"
    fake.tokens.codes[code] = "granted"
    completed = await complete_connection(
        session, user_id, access.org_id, code=code, state=state, error="", error_description=""
    )
    connection = await session.get(CalendarConnection, completed.connection_id)
    await run_discovery(session, connection.id, connection.generation)
    primary = await session.scalar(
        select(ConnectedCalendar)
        .where(ConnectedCalendar.connection_id == connection.id, ConnectedCalendar.is_primary)
        .execution_options(populate_existing=True)
    )
    return NS(
        connection_id=connection.id,
        generation=connection.generation,
        connected_id=primary.id,
        calendar_id=primary.calendar_id,
    )


async def _mirror(session, *connected: NS) -> None:
    for account in connected:
        await run_sync(session, account.connected_id, account.generation, recording_indexer())
    await session.rollback()


async def _linked_event_id(session, connected_id: UUID, provider_event_id: str) -> UUID:
    return await session.scalar(
        select(CalendarEventLink.event_id).where(
            CalendarEventLink.connected_calendar_id == connected_id,
            CalendarEventLink.provider_event_id == provider_event_id,
        )
    )


class TestConnectedAccounts:
    async def test_the_account_is_disconnected_and_its_mirror_removed_without_cancelling_anything(
        self, session, access, world, providers
    ) -> None:
        peer_email = await session.scalar(select(User.email).where(User.id == access.peer_id))
        providers.google.put_event(
            providers.google.email,
            _google_event(
                "evt-review",
                "Design review",
                attendees=[
                    {
                        "email": providers.google.email,
                        "self": True,
                        "responseStatus": "accepted",
                        "organizer": True,
                    },
                    {"email": peer_email.lower(), "responseStatus": "accepted"},
                ],
            ),
        )
        member = await _connect(
            session, access, providers, CalendarProvider.GOOGLE, access.member_id
        )
        await _mirror(session, member)
        event_id = await _linked_event_id(session, member.connected_id, "evt-review")
        assert access.peer_id in await _attendee_ids(session, event_id)
        refresh_token = next(iter(providers.google.tokens.refresh_tokens))

        await _erase(session, access, world)

        assert await _fresh(session, CalendarConnection, member.connection_id) is None
        assert await _fresh(session, ConnectedCalendar, member.connected_id) is None
        assert await _fresh(session, Calendar, member.calendar_id) is None
        assert await _fresh(session, CalendarEvent, event_id) is None
        leftovers = [
            await session.scalar(select(func.count()).select_from(model).where(condition))
            for model, condition in (
                (CalendarEventLink, CalendarEventLink.event_id == event_id),
                (CalendarConnectionAttempt, CalendarConnectionAttempt.user_id == access.member_id),
            )
        ]
        assert leftovers == [0, 0]
        # The meeting goes on at the provider, so nobody is told it was cancelled.
        assert await _cancellations(session, access) == {}
        world.told.assert_not_awaited()
        untouched = providers.google.events[providers.google.email]["evt-review"]
        assert untouched["status"] == _CONFIRMED
        assert await _erasure_audits(session, access, event_id) == []
        # The grant is revoked by the queued job even though the connection row is gone.
        assert len(providers.cleanups) == 1
        assert refresh_token not in repr(providers.cleanups[0])
        assert not providers.google.tokens.revoked
        result = await lifecycle_jobs.cleanup_calendar_connection({}, *providers.cleanups[0])
        assert result["status"] == CleanupStatus.DONE
        assert providers.google.tokens.revoked

    @pytest.mark.parametrize("continues", [True, False])
    async def test_someone_who_had_left_still_takes_their_private_mirror_along(
        self, session, access, world, providers, continues: bool
    ) -> None:
        providers.google.put_event(
            providers.google.email, _google_event("evt-dentist", "Dentist", attendees=[])
        )
        member = await _connect(
            session, access, providers, CalendarProvider.GOOGLE, access.member_id
        )
        await _mirror(session, member)
        event_id = await _linked_event_id(session, member.connected_id, "evt-dentist")

        await _erase(session, access, world, continues=continues, membership_ended=True)

        assert await _fresh(session, CalendarConnection, member.connection_id) is None
        assert await _fresh(session, CalendarEvent, event_id) is None

    async def test_an_interrupted_run_still_removes_the_mirror_without_cancelling_anything(
        self, session, access, world, providers
    ) -> None:
        peer_email = await session.scalar(select(User.email).where(User.id == access.peer_id))
        providers.google.put_event(
            providers.google.email,
            _google_event(
                "evt-review",
                "Design review",
                attendees=[{"email": peer_email.lower(), "responseStatus": "accepted"}],
            ),
        )
        member = await _connect(
            session, access, providers, CalendarProvider.GOOGLE, access.member_id
        )
        await _mirror(session, member)
        event_id = await _linked_event_id(session, member.connected_id, "evt-review")

        with (
            patch.object(ConnectionDeparture, "_empty_mirrors", side_effect=RuntimeError(_LOST)),
            pytest.raises(RuntimeError, match=_LOST),
        ):
            await _erase(session, access, world)
        await session.rollback()
        # Disconnected, so its mirror now looks like any personal calendar with an attended event.
        stopped = await _fresh(session, CalendarConnection, member.connection_id)
        assert stopped.status == ConnectionStatus.DISCONNECTED
        detached = await _fresh(session, Calendar, member.calendar_id)
        assert detached.calendar_type == CalendarType.PERSONAL
        assert await _fresh(session, CalendarEvent, event_id) is not None

        await _erase(session, access, world)

        assert await _fresh(session, CalendarConnection, member.connection_id) is None
        assert await _fresh(session, Calendar, member.calendar_id) is None
        assert await _fresh(session, CalendarEvent, event_id) is None
        assert await _cancellations(session, access) == {}
        world.told.assert_not_awaited()
        assert len(providers.cleanups) == 1

    async def test_an_account_connected_before_the_person_left_goes_and_their_calendar_stays(
        self, session, access, world, providers
    ) -> None:
        member = await _connect(
            session, access, providers, CalendarProvider.GOOGLE, access.member_id
        )
        own = _calendar(access, access.member_id, "Own")
        await _seed(session, own)
        planned = _event(own, access.member_id, "Planned here")
        await _seed(session, planned)

        await _erase(session, access, world, membership_ended=True)

        assert await _fresh(session, CalendarConnection, member.connection_id) is None
        assert await _fresh(session, ConnectedCalendar, member.connected_id) is None
        assert len(providers.cleanups) == 1
        assert await _fresh(session, Calendar, own.id) is not None
        assert await _fresh(session, CalendarEvent, planned.id) is not None

    async def test_a_colleague_whose_account_holds_the_same_meeting_keeps_it(
        self, session, access, world, providers
    ) -> None:
        uid = f"shared-{generate_id().hex[:8]}@google.com"
        member_email = providers.google.email
        providers.google.put_event(
            member_email,
            _google_event(
                "evt-meet",
                "Quarterly sync",
                iCalUID=uid,
                attendees=[{"email": providers.graph.email, "responseStatus": "needsAction"}],
            ),
        )
        providers.graph.put_event(
            _graph_event(
                "AAMk-meet",
                "Quarterly sync",
                iCalUId=uid,
                isOrganizer=False,
                organizer={"emailAddress": {"address": member_email, "name": "Member"}},
                attendees=[
                    {
                        "emailAddress": {"address": providers.graph.email},
                        "type": "required",
                        "status": {"response": "accepted"},
                    },
                ],
            )
        )
        member = await _connect(
            session, access, providers, CalendarProvider.GOOGLE, access.member_id
        )
        peer = await _connect(session, access, providers, CalendarProvider.MICROSOFT, access.peer_id)
        await _mirror(session, member, peer)
        event_id = await _linked_event_id(session, member.connected_id, "evt-meet")
        assert await _linked_event_id(session, peer.connected_id, "AAMk-meet") == event_id

        await _erase(session, access, world)

        kept = await _fresh(session, CalendarEvent, event_id)
        assert (kept.calendar_id, kept.organizer_id) == (peer.calendar_id, access.peer_id)
        assert not kept.is_deleted
        links = (
            await session.execute(
                select(CalendarEventLink.connected_calendar_id, CalendarEventLink.is_owner_link)
                .where(CalendarEventLink.event_id == event_id)
                .execution_options(populate_existing=True)
            )
        ).all()
        assert links == [(peer.connected_id, True)]
        assert await _attendee_ids(session, event_id) == {access.peer_id: AttendeeRole.ORGANIZER}
        assert await _fresh(session, Calendar, member.calendar_id) is None
        assert await _fresh(session, CalendarConnection, peer.connection_id) is not None
