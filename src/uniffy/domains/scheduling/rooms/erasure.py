"""What an erased account leaves behind in one organization's rooms and bookings."""

from datetime import UTC, datetime
from uuid import UUID

from loguru import logger
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.audit import write_audit_event
from uniffy.core.audit.actions import Action
from uniffy.core.models.audit.event import AuditResourceType
from uniffy.core.models.rooms.booking import RoomBooking
from uniffy.core.models.rooms.room import Room
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import BookingStatus, ContentType
from uniffy.core.users.erasure import (
    ERASURE_AUDIT_REASON,
    ErasureScope,
    ErasureServices,
    register_organization_eraser,
)
from uniffy.core.users.relabel import relabel_content
from uniffy.domains.bookmarks.purge import stage_bookmark_purge
from uniffy.domains.permissions.purge import stage_grant_purge
from uniffy.domains.permissions.requests.purge import stage_access_request_purge
from uniffy.domains.permissions.succession import OwnershipSuccession
from uniffy.domains.scheduling.rooms.bookings import BookingOperations
from uniffy.domains.scheduling.rooms.lifecycle import RoomOperations
from uniffy.domains.tags.context import ContentTagMutations

logger = logger.bind(component="scheduling.rooms.erasure")

_BATCH_SIZE = 100


async def erase_rooms_content(
    session: AsyncSession, scope: ErasureScope, services: ErasureServices
) -> None:
    await _RoomErasure(session, scope, services).run()


def register_rooms_erasure() -> None:
    register_organization_eraser("rooms", erase_rooms_content)


class _RoomErasure:
    def __init__(
        self, session: AsyncSession, scope: ErasureScope, services: ErasureServices
    ) -> None:
        self.session = session
        self.scope = scope
        self.search_indexer = services.search_indexer
        self.rooms = RoomOperations(session, services.search_indexer)
        self.succession = OwnershipSuccession(session, services.search_indexer)

    async def run(self) -> None:
        await self._settle_bookings()
        await self._settle_rooms()
        await relabel_content(
            self.session,
            self.scope.organization_id,
            self.scope.user_id,
            Room,
            self.rooms._index_for_search,
        )

    async def _settle_bookings(self) -> None:
        organization_id, user_id = self.scope.organization_id, self.scope.user_id
        own = (RoomBooking.organization_id == organization_id, RoomBooking.user_id == user_id)
        if self.scope.membership_ended:
            # The organization kept these reservations when the person left.
            return
        if not self.scope.organization_continues:
            await self.session.execute(delete(RoomBooking).where(*own))
            await self.session.commit()
            return
        bookings = BookingOperations(self.session)
        while True:
            # A booking made for a calendar event shares that event's fate, which the calendar
            # decides; past bookings stay as the room's history.
            booking_ids = (
                await self.session.scalars(
                    select(RoomBooking.id)
                    .where(
                        *own,
                        RoomBooking.event_id.is_(None),
                        RoomBooking.status != BookingStatus.CANCELLED,
                        RoomBooking.end_time > datetime.now(UTC),
                    )
                    .order_by(RoomBooking.id)
                    .limit(_BATCH_SIZE)
                )
            ).all()
            if not booking_ids:
                return
            for booking_id in booking_ids:
                # Cancelling one's own booking needs no membership, so the erased account may.
                await bookings.cancel_booking(user_id, organization_id, booking_id)

    async def _settle_rooms(self) -> None:
        after: UUID | None = None
        while True:
            page = select(Room.id).where(
                Room.organization_id == self.scope.organization_id,
                Room.owner_id == self.scope.user_id,
            )
            if after is not None:
                page = page.where(Room.id > after)
            room_ids = (await self.session.scalars(page.order_by(Room.id).limit(_BATCH_SIZE))).all()
            if not room_ids:
                return
            for room_id in room_ids:
                await self._settle_room(room_id)
            after = room_ids[-1]

    async def _settle_room(self, room_id: UUID) -> None:
        organization_id, user_id = self.scope.organization_id, self.scope.user_id
        room = await self.session.scalar(
            select(Room)
            .where(Room.id == room_id, Room.organization_id == organization_id)
            .execution_options(populate_existing=True)
        )
        if room is None or room.owner_id != user_id:
            return
        if self.scope.organization_continues and not room.is_deleted:
            successor_id = await self.succession.succeed_departed_owner(
                organization_id, ContentType.ROOM, room_id, departed_owner_id=user_id
            )
            if successor_id is not None:
                return
        if self.scope.membership_ended:
            return
        if self.scope.organization_continues and await self.succession.others_can_reach(
            organization_id,
            ContentType.ROOM,
            room_id,
            access_mode=room.access_mode,
            departed_owner_id=user_id,
        ):
            # Someone who may return still books it, so it stays as it is, without an owner.
            return
        await self._destroy(room_id)

    async def _destroy(self, room_id: UUID) -> None:
        """Its bookings go with it; the row's foreign key removes them."""
        organization_id, user_id = self.scope.organization_id, self.scope.user_id
        room = await self.session.scalar(
            select(Room)
            .where(
                Room.id == room_id,
                Room.organization_id == organization_id,
                Room.owner_id == user_id,
            )
            .with_for_update()
        )
        if room is None:
            await self.session.rollback()
            return
        tags = ContentTagMutations(self.session, self.search_indexer)
        untagged = await tags.stage_unassign_all_for_urn(
            actor_id=user_id,
            organization_id=organization_id,
            content_urn=build_content_urn(ContentType.ROOM, room_id),
        )
        # Other people's bookmarks and access requests have nothing left to point at.
        for stage_purge in (stage_bookmark_purge, stage_access_request_purge, stage_grant_purge):
            await stage_purge(
                self.session,
                organization_id=organization_id,
                content_type=ContentType.ROOM,
                content_ids=[room_id],
            )
        await self.session.execute(delete(Room).where(Room.id == room_id))
        await write_audit_event(
            self.session,
            organization_id=organization_id,
            actor_user_id=user_id,
            action=Action.ROOM_DELETED,
            resource_type=AuditResourceType.ROOM,
            resource_id=room_id,
            details={"reason": ERASURE_AUDIT_REASON, "permanent": True},
        )
        await self.session.commit()
        try:
            await tags.finish_unassign_all_after_commit(untagged)
        except Exception:
            logger.opt(exception=True).warning("Removed room tag projection failed")
        await self.rooms.finish_room_removal(organization_id, room_id)
