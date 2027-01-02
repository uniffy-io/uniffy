"""Room-owned booking boundary for calendar events."""

from collections.abc import Sequence
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.errors import ValidationError
from uniffy.core.models.calendar.event import CalendarEvent
from uniffy.core.models.rooms.booking import RoomBooking
from uniffy.core.models.rooms.room import Room
from uniffy.core.types import BookingStatus, RoomStatus
from uniffy.domains.scheduling.rooms import queries
from uniffy.domains.scheduling.rooms.bookings import BookingOperations
from uniffy.domains.scheduling.rooms.lifecycle import RoomOperations


class EventBookingOperations:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session
        self.bookings = BookingOperations(session)

    async def validate_room(
        self,
        user_id: UUID,
        organization_id: UUID,
        room_id: UUID,
        start_time: datetime,
        end_time: datetime,
    ) -> None:
        room = await RoomOperations(self.session).get_by_id(user_id, organization_id, room_id)
        if room.status != RoomStatus.ACTIVE:
            raise ValidationError(
                "room",
                f"Room '{room.name}' is not available for booking (status: {room.status.value}).",
            )
        if await queries.check_booking_conflict(self.session, room_id, start_time, end_time):
            raise ValidationError("room", "Room is already booked for this time slot.")

    async def stage(
        self,
        user_id: UUID,
        organization_id: UUID,
        room_id: UUID,
        start_time: datetime,
        end_time: datetime,
        title: str,
        event_id: UUID,
    ) -> RoomBooking:
        return await self.bookings.stage_booking(
            user_id=user_id,
            organization_id=organization_id,
            room_id=room_id,
            start_time=start_time,
            end_time=end_time,
            title=title,
            event_id=event_id,
        )

    async def cancel(self, event_id: UUID) -> None:
        await self.bookings.cancel_booking_for_event(event_id)

    async def stage_cancel(self, organization_id: UUID, event_ids: Sequence[UUID]) -> None:
        await self.session.execute(
            update(RoomBooking)
            .where(
                RoomBooking.organization_id == organization_id,
                RoomBooking.event_id.in_(event_ids),
            )
            .values(status=BookingStatus.CANCELLED, updated_at=datetime.now(UTC))
        )

    async def stage_first_day_gone(
        self,
        event_id: UUID,
        next_day: tuple[datetime, datetime] | None,
        edited: CalendarEvent | None,
    ) -> None:
        """A series books its room for its first day. Once that day is gone the booking follows
        the series to ``next_day``, and a day edited on its own keeps the room for itself.

        A room somebody else has at the new time is given up.
        """
        booking = await queries.get_booking_for_event(self.session, event_id)
        if booking is None:
            return
        await self.session.execute(
            select(Room.id).where(Room.id == booking.room_id).with_for_update()
        )
        if edited is not None and await self._is_free(booking, edited.start_time, edited.end_time):
            self.session.add(
                RoomBooking(
                    room_id=booking.room_id,
                    organization_id=booking.organization_id,
                    user_id=booking.user_id,
                    event_id=edited.id,
                    title=edited.title,
                    start_time=edited.start_time,
                    end_time=edited.end_time,
                    notes=booking.notes,
                )
            )
            await self.session.flush()
        if next_day is not None and await self._is_free(booking, *next_day):
            booking.start_time, booking.end_time = next_day
        else:
            booking.status = BookingStatus.CANCELLED
        booking.updated_at = datetime.now(UTC)

    async def stage_goes_on_as(self, day_id: UUID, event_id: UUID) -> None:
        """A series that stops has the room of the one day it goes on as, and no other."""
        booking = await queries.get_booking_for_event(self.session, day_id)
        for_later_day = await queries.get_booking_for_event(self.session, event_id)
        if for_later_day is not None:
            for_later_day.status = BookingStatus.CANCELLED
            for_later_day.updated_at = datetime.now(UTC)
        if booking is not None:
            booking.event_id = event_id
            await self.session.flush()

    async def _is_free(self, booking: RoomBooking, start_time: datetime, end_time: datetime) -> bool:
        """Whether the room is free then, were it not for ``booking`` itself."""
        return not await queries.check_booking_conflict(
            self.session, booking.room_id, start_time, end_time, exclude_booking_id=booking.id
        )

    async def replace(
        self,
        user_id: UUID,
        organization_id: UUID,
        event_id: UUID,
        room_id: UUID | None,
        start_time: datetime,
        end_time: datetime,
        title: str,
    ) -> RoomBooking | None:
        await self.cancel(event_id)
        if room_id is None:
            return None
        return await self.bookings.create_booking(
            user_id=user_id,
            organization_id=organization_id,
            room_id=room_id,
            start_time=start_time,
            end_time=end_time,
            title=title,
            event_id=event_id,
        )
