"""What account erasure does to the person's rooms and room bookings, on real rows."""

from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace as NS
from uuid import UUID

import pytest
import pytest_asyncio
from sqlalchemy import delete, func, select, update

from uniffy.core.audit.actions import Action
from uniffy.core.models.audit.event import AuditEvent
from uniffy.core.models.bookmarks.bookmark import Bookmark
from uniffy.core.models.calendar.attendee import EventAttendee
from uniffy.core.models.calendar.calendar import Calendar
from uniffy.core.models.calendar.event import CalendarEvent
from uniffy.core.models.login.user import User
from uniffy.core.models.permissions.content_access_request import ContentAccessRequest
from uniffy.core.models.permissions.content_member import ContentMember
from uniffy.core.models.rooms.booking import RoomBooking
from uniffy.core.models.rooms.room import Room
from uniffy.core.models.shared import AttendeeRole, AttendeeStatus
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import (
    AccessMode,
    BookingStatus,
    ContentRole,
    ContentType,
    RoomType,
    SubjectType,
)
from uniffy.core.users.erasure import ERASURE_AUDIT_REASON, ErasureScope, ErasureServices
from uniffy.domains.permissions.succession import SUCCESSION_NOTE
from uniffy.domains.scheduling.calendar.erasure import erase_calendar_content
from uniffy.domains.scheduling.rooms.erasure import erase_rooms_content
from uniffy.domains.scheduling.rooms.lifecycle import RoomOperations
from uniffy.tests.integration.access.recording_search import (
    RecordingSearchEngine,
    recording_indexer,
)
from uniffy.tests.integration.access.recording_storage import RecordingStorage

pytestmark = pytest.mark.asyncio(loop_scope="session")

_SOON = (datetime.now(UTC) + timedelta(days=3)).replace(microsecond=0)
_LONG_AGO = _SOON - timedelta(days=60)


def _room(organization_id: UUID, owner_id: UUID, name: str, **fields) -> Room:
    fields.setdefault("access_mode", AccessMode.OWNER_ONLY)
    return Room(
        organization_id=organization_id,
        owner_id=owner_id,
        name=name,
        room_type=RoomType.MEETING_ROOM,
        **fields,
    )


def _booking(room: Room, user_id: UUID, start: datetime, **fields) -> RoomBooking:
    return RoomBooking(
        room_id=room.id,
        organization_id=room.organization_id,
        user_id=user_id,
        title="Planning",
        start_time=start,
        end_time=start + timedelta(hours=1),
        **fields,
    )


def _grant(access, room: Room, subject_id: UUID, role: ContentRole) -> ContentMember:
    return ContentMember(
        organization_id=access.org_id,
        content_type=ContentType.ROOM,
        content_id=room.id,
        subject_type=SubjectType.USER,
        subject_id=subject_id,
        role=role,
        added_by_user_id=access.member_id,
    )


@pytest_asyncio.fixture(loop_scope="session")
async def world(session, access) -> AsyncIterator[NS]:
    engine = RecordingSearchEngine()
    services = ErasureServices(search_indexer=recording_indexer(engine), storage=RecordingStorage())
    try:
        yield NS(engine=engine, services=services)
    finally:
        await session.rollback()
        await session.execute(
            delete(RoomBooking).where(RoomBooking.organization_id.in_(access.org_ids))
        )
        await session.execute(delete(Room).where(Room.organization_id.in_(access.org_ids)))
        await session.commit()


async def _seed(session, *rows) -> None:
    for row in rows:
        session.add(row)
        await session.flush()
    await session.commit()


def _scope(access, user_id: UUID, continues: bool) -> ErasureScope:
    return ErasureScope(
        user_id=user_id,
        organization_id=access.other_org_id if user_id == access.outsider_id else access.org_id,
        organization_continues=continues,
        delete_authored_content=False,
    )


async def _erase(
    session, access, world: NS, *, user_id: UUID | None = None, continues: bool = True
) -> None:
    """The account is inactive long before its content is settled."""
    user_id = user_id or access.member_id
    await session.execute(update(User).where(User.id == user_id).values(is_active=False))
    await session.commit()
    await erase_rooms_content(session, _scope(access, user_id, continues), world.services)
    await session.rollback()


async def _fresh(session, model, row_id: UUID):
    return await session.scalar(
        select(model).where(model.id == row_id).execution_options(populate_existing=True)
    )


async def _transfer_notes(session, access, room_id: UUID) -> list[tuple[str, str]]:
    rows = await session.execute(
        select(AuditEvent.details).where(
            AuditEvent.organization_id == access.org_id,
            AuditEvent.action == Action.PERMISSIONS_OWNERSHIP_TRANSFERRED,
            AuditEvent.resource_id == room_id,
        )
    )
    return [(details["new_owner_id"], details["note"]) for details in rows.scalars()]


class TestRooms:
    async def test_a_shared_room_passes_to_someone_who_already_had_it(
        self, session, access, world
    ) -> None:
        room = _room(
            access.org_id, access.member_id, "Boardroom", access_mode=AccessMode.EXPLICIT_MEMBERS
        )
        await _seed(session, room)
        await _seed(session, _grant(access, room, access.peer_id, ContentRole.VIEWER))
        room_id = room.id

        await _erase(session, access, world)

        assert (await _fresh(session, Room, room_id)).owner_id == access.peer_id
        assert await _transfer_notes(session, access, room_id) == [
            (str(access.peer_id), SUCCESSION_NOTE)
        ]

    async def test_a_room_nobody_shared_goes_with_the_account(self, session, access, world) -> None:
        room = _room(access.org_id, access.member_id, "Phone booth")
        await _seed(session, room)
        await RoomOperations(session, world.services.search_indexer)._index_for_search(room)
        await session.commit()
        room_id = room.id

        await _erase(session, access, world)

        # No administrator inherits a room they were never given.
        assert await _fresh(session, Room, room_id) is None
        assert world.engine.indexed(ContentType.ROOM, room_id) is None
        assert await _transfer_notes(session, access, room_id) == []

    async def test_a_room_a_locked_colleague_can_still_book_stays_without_an_owner(
        self, session, access, world
    ) -> None:
        room = _room(
            access.org_id, access.member_id, "Quiet room", access_mode=AccessMode.EXPLICIT_MEMBERS
        )
        await _seed(session, room)
        await _seed(session, _grant(access, room, access.peer_id, ContentRole.EDITOR))
        held = _booking(room, access.peer_id, _SOON)
        await _seed(session, held)
        await session.execute(update(User).where(User.id == access.peer_id).values(is_active=False))
        await session.commit()
        room_id, held_id = room.id, held.id

        try:
            await _erase(session, access, world)

            assert (await _fresh(session, Room, room_id)).owner_id == access.member_id
            assert await _fresh(session, RoomBooking, held_id) is not None
        finally:
            await session.rollback()
            await session.execute(
                update(User).where(User.id == access.peer_id).values(is_active=True)
            )
            await session.commit()

    async def test_a_trashed_room_is_destroyed_with_its_bookings(
        self, session, access, world
    ) -> None:
        room = _room(
            access.org_id,
            access.member_id,
            "Demolished",
            is_deleted=True,
            deleted_at=datetime.now(UTC),
        )
        await _seed(session, room)
        held = _booking(room, access.peer_id, _LONG_AGO)
        await _seed(session, held)
        await RoomOperations(session, world.services.search_indexer)._index_for_search(room)
        await session.commit()
        room_id, held_id = room.id, held.id

        await _erase(session, access, world)

        assert await _fresh(session, Room, room_id) is None
        assert await _fresh(session, RoomBooking, held_id) is None
        assert world.engine.indexed(ContentType.ROOM, room_id) is None
        deletions = await session.execute(
            select(AuditEvent.details).where(
                AuditEvent.organization_id == access.org_id,
                AuditEvent.action == Action.ROOM_DELETED,
                AuditEvent.resource_id == room_id,
            )
        )
        assert [details["reason"] for details in deletions.scalars()] == [ERASURE_AUDIT_REASON]

    async def test_what_other_people_pointed_at_a_destroyed_room_goes_with_it(
        self, session, access, world
    ) -> None:
        doomed = _room(access.org_id, access.member_id, "Phone booth")
        staying = _room(access.org_id, access.peer_id, "Library")
        await _seed(session, doomed, staying)
        for room in (doomed, staying):
            urn = build_content_urn(ContentType.ROOM, room.id)
            await _seed(
                session,
                Bookmark(
                    user_id=access.peer_id,
                    organization_id=access.org_id,
                    urn=urn,
                    content_type=ContentType.ROOM,
                ),
                ContentAccessRequest(
                    organization_id=access.org_id,
                    requester_id=access.admin_id,
                    requested_urn=urn,
                    original_content_type=ContentType.ROOM,
                    original_content_id=room.id,
                    canonical_content_type=ContentType.ROOM,
                    canonical_content_id=room.id,
                ),
            )
        doomed_id = doomed.id
        staying_urn = build_content_urn(ContentType.ROOM, staying.id)

        await _erase(session, access, world)

        assert await _fresh(session, Room, doomed_id) is None
        bookmarks = await session.scalars(
            select(Bookmark.urn).where(Bookmark.organization_id == access.org_id)
        )
        requests = await session.scalars(
            select(ContentAccessRequest.requested_urn).where(
                ContentAccessRequest.organization_id == access.org_id
            )
        )
        assert (bookmarks.all(), requests.all()) == ([staying_urn], [staying_urn])


class TestBookings:
    async def test_upcoming_bookings_are_cancelled_and_past_ones_stay(
        self, session, access, world
    ) -> None:
        room = _room(
            access.org_id,
            access.owner_id,
            "Atrium",
            access_mode=AccessMode.OPEN_TO_ORG,
            baseline_role=ContentRole.VIEWER,
        )
        await _seed(session, room)
        upcoming = _booking(room, access.member_id, _SOON)
        held = _booking(room, access.member_id, _LONG_AGO)
        colleagues = _booking(room, access.peer_id, _SOON + timedelta(hours=2))
        await _seed(session, upcoming, held, colleagues)
        ids = (upcoming.id, held.id, colleagues.id)

        await _erase(session, access, world)

        statuses = [(await _fresh(session, RoomBooking, booking_id)).status for booking_id in ids]
        assert statuses == [
            BookingStatus.CANCELLED,
            BookingStatus.CONFIRMED,
            BookingStatus.CONFIRMED,
        ]
        # The room's history keeps the booking, attributed to the placeholder account.
        assert (await _fresh(session, RoomBooking, ids[1])).user_id == access.member_id

    @pytest.mark.parametrize("rooms_first", [True, False], ids=["rooms-first", "calendar-first"])
    async def test_a_booking_made_for_an_event_follows_that_event_in_either_order(
        self, session, access, world, rooms_first: bool
    ) -> None:
        room = _room(
            access.org_id,
            access.owner_id,
            "Atrium",
            access_mode=AccessMode.OPEN_TO_ORG,
            baseline_role=ContentRole.VIEWER,
        )
        own = Calendar(
            organization_id=access.org_id,
            owner_id=access.member_id,
            name="My Calendar",
            is_default=True,
            access_mode=AccessMode.OWNER_ONLY,
        )
        team = Calendar(
            organization_id=access.org_id,
            owner_id=access.peer_id,
            name="Team",
            access_mode=AccessMode.OPEN_TO_ORG,
            baseline_role=ContentRole.EDITOR,
        )
        await _seed(session, room, own, team)
        ending, staying = (
            CalendarEvent(
                organization_id=access.org_id,
                organizer_id=access.member_id,
                calendar_id=calendar.id,
                title=title,
                start_time=_SOON + offset,
                end_time=_SOON + offset + timedelta(hours=1),
                access_mode=AccessMode.OWNER_ONLY,
            )
            for calendar, title, offset in (
                (own, "Solo prep", timedelta()),
                (team, "Team review", timedelta(hours=3)),
            )
        )
        await _seed(session, ending, staying)
        bookings = [
            _booking(room, access.member_id, event.start_time, event_id=event.id)
            for event in (ending, staying)
        ]
        await _seed(
            session,
            *bookings,
            *(
                EventAttendee(
                    event_id=event.id,
                    user_id=access.member_id,
                    status=AttendeeStatus.ACCEPTED,
                    role=AttendeeRole.ORGANIZER,
                )
                for event in (ending, staying)
            ),
        )
        ending_id, staying_id = ending.id, staying.id
        ended_booking_id, kept_booking_id = (booking.id for booking in bookings)
        await session.execute(
            update(User).where(User.id == access.member_id).values(is_active=False)
        )
        await session.commit()
        scope = _scope(access, access.member_id, continues=True)
        erasers = [erase_rooms_content, erase_calendar_content]

        for eraser in erasers if rooms_first else reversed(erasers):
            await eraser(session, scope, world.services)
        await session.rollback()

        assert await _fresh(session, CalendarEvent, ending_id) is None
        ended = await _fresh(session, RoomBooking, ended_booking_id)
        assert (ended.status, ended.event_id) == (BookingStatus.CANCELLED, None)
        assert (await _fresh(session, CalendarEvent, staying_id)).organizer_id == access.peer_id
        kept = await _fresh(session, RoomBooking, kept_booking_id)
        assert (kept.status, kept.event_id) == (BookingStatus.CONFIRMED, staying_id)


class TestWholeOrganization:
    async def test_nothing_survives_in_an_organization_that_does_not_continue(
        self, session, access, world
    ) -> None:
        room = _room(
            access.other_org_id,
            access.outsider_id,
            "Only room",
            access_mode=AccessMode.OPEN_TO_ORG,
            baseline_role=ContentRole.VIEWER,
        )
        await _seed(session, room)
        await _seed(
            session,
            _booking(room, access.outsider_id, _SOON),
            _booking(room, access.outsider_id, _LONG_AGO),
        )
        room_id = room.id

        await _erase(session, access, world, user_id=access.outsider_id, continues=False)

        assert await _fresh(session, Room, room_id) is None
        left = await session.scalar(
            select(func.count())
            .select_from(RoomBooking)
            .where(RoomBooking.organization_id == access.other_org_id)
        )
        assert left == 0

    async def test_a_second_run_changes_nothing(self, session, access, world) -> None:
        private = _room(access.org_id, access.member_id, "Phone booth")
        shared = _room(
            access.org_id, access.member_id, "Boardroom", access_mode=AccessMode.EXPLICIT_MEMBERS
        )
        await _seed(session, private, shared)
        await _seed(
            session,
            _grant(access, shared, access.peer_id, ContentRole.EDITOR),
            _booking(shared, access.member_id, _SOON),
            _booking(shared, access.member_id, _LONG_AGO),
        )

        async def state() -> tuple:
            rooms = await session.execute(
                select(Room.id, Room.owner_id)
                .where(Room.organization_id == access.org_id)
                .order_by(Room.id)
            )
            bookings = await session.execute(
                select(RoomBooking.id, RoomBooking.status, RoomBooking.updated_at)
                .where(RoomBooking.organization_id == access.org_id)
                .order_by(RoomBooking.id)
            )
            audits = await session.scalar(
                select(func.count())
                .select_from(AuditEvent)
                .where(AuditEvent.organization_id == access.org_id)
            )
            return rooms.all(), bookings.all(), audits

        await _erase(session, access, world)
        settled = await state()

        await _erase(session, access, world)

        assert await state() == settled
        assert [owner_id for _, owner_id in settled[0]] == [access.peer_id]
