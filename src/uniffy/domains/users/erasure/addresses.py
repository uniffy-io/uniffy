"""Rows that hold the person's mail address itself instead of a reference to the account."""

from uuid import UUID

from sqlalchemy import Select, delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.calendar.participant import CalendarEventParticipant
from uniffy.core.models.login.invitation import Invitation
from uniffy.core.models.login.organization_member import OrganizationMember
from uniffy.infrastructure.database.session import allow_long_statements


def _organizations_of(user_id: UUID) -> Select[tuple[UUID]]:
    return select(OrganizationMember.organization_id).where(OrganizationMember.user_id == user_id)


async def stage_address_removal(
    session: AsyncSession, user_id: UUID, email: str, *, address_verified: bool
) -> None:
    """Anyone can register an address, so only a verified one reaches beyond the organizations the
    account belonged to. A guest on another tenant's calendar stays either way: who that tenant
    invited is its own record.
    """
    address = email.strip().lower()
    await allow_long_statements(session)
    # Found by the account, because it may have accepted them under an address it has since given up.
    await session.execute(delete(Invitation).where(Invitation.accepted_by_user_id == user_id))
    invitations = delete(Invitation).where(Invitation.email == address)
    if not address_verified:
        invitations = invitations.where(Invitation.organization_id.in_(_organizations_of(user_id)))
    await session.execute(invitations.execution_options(synchronize_session=False))
    await session.execute(
        delete(CalendarEventParticipant)
        .where(
            func.lower(CalendarEventParticipant.email) == address,
            CalendarEventParticipant.organization_id.in_(_organizations_of(user_id)),
        )
        .execution_options(synchronize_session=False)
    )
