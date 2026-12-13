"""The seats an organization may buy, checked by the API gate and again by the job."""

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.login.organization import Organization
from uniffy.domains.billing.catalog import SeatRange
from uniffy.domains.billing.errors import (
    BillingSeatsBelowInvitationsError,
    BillingSeatsBelowMembersError,
    BillingSeatsOutOfRangeError,
)
from uniffy.domains.organizations.caps import count_active_members, count_pending_invitations


async def require_seats_cover_members(
    session: AsyncSession, organization_id: UUID, seats: int
) -> None:
    """Open invitations count like they do at invite time once the seats would lower the member
    cap, since the invitee would then fail to join. Raising the cap never refuses on them.
    """
    active = await count_active_members(session, organization_id)
    if seats < active:
        raise BillingSeatsBelowMembersError(active)
    cap = await session.scalar(
        select(Organization.max_members).where(Organization.id == organization_id)
    )
    if cap is not None and seats >= cap:
        return
    pending = await count_pending_invitations(session, organization_id)
    if seats < active + pending:
        raise BillingSeatsBelowInvitationsError(active, pending)


def require_seats_in_range(seat_range: SeatRange | None, seats: int) -> None:
    if seat_range is None:
        raise BillingSeatsOutOfRangeError()
    if seats not in seat_range:
        raise BillingSeatsOutOfRangeError(seat_range.min_seats, seat_range.max_seats)
