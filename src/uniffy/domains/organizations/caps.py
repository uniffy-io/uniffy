"""Member counts behind the member cap, and the cap fields other owners write on an organization."""

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import ColumnElement, ScalarSelect, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.errors import NotFoundError
from uniffy.core.models.login.invitation import Invitation
from uniffy.core.models.login.organization import Organization
from uniffy.core.models.login.organization_member import OrganizationMember
from uniffy.core.models.login.user import User


def active_member_count(organization_id: UUID | ColumnElement[UUID]) -> ScalarSelect[int]:
    """Given `Organization.id` it correlates with each row of the enclosing query."""
    return (
        select(func.count(OrganizationMember.id))
        .where(
            OrganizationMember.organization_id == organization_id,
            OrganizationMember.is_active.is_(True),
        )
        .correlate_except(OrganizationMember)
        .scalar_subquery()
    )


async def count_active_members(session: AsyncSession, organization_id: UUID) -> int:
    result = await session.execute(select(active_member_count(organization_id)))
    return int(result.scalar_one())


async def count_pending_invitations(
    session: AsyncSession, organization_id: UUID, *, excluding_email: str | None = None
) -> int:
    """Open invitations, each holding a seat until it resolves. One addressed to an active
    member holds none, since that person's seat is already counted.
    """
    addressed_to_member = (
        select(OrganizationMember.id)
        .join(User, User.id == OrganizationMember.user_id)
        .where(
            OrganizationMember.organization_id == organization_id,
            OrganizationMember.is_active.is_(True),
            User.email == Invitation.email,
        )
        .exists()
    )
    query = (
        select(func.count())
        .select_from(Invitation)
        .where(
            Invitation.organization_id == organization_id,
            Invitation.accepted_at.is_(None),
            Invitation.revoked_at.is_(None),
            Invitation.expires_at > datetime.now(UTC),
            ~addressed_to_member,
        )
    )
    if excluding_email is not None:
        query = query.where(Invitation.email != excluding_email)
    result = await session.execute(query)
    return int(result.scalar_one())


async def stage_organization_caps(
    session: AsyncSession,
    organization_id: UUID,
    *,
    plan: str,
    max_members: int | None,
) -> Organization:
    """Locks the row against member adds, so a cap change and a join cannot interleave.

    NO KEY UPDATE still conflicts with their FOR UPDATE but not with the KEY SHARE lock every
    foreign key insert into the organization takes.
    """
    org = await session.scalar(
        select(Organization)
        .where(Organization.id == organization_id)
        .with_for_update(key_share=True)
    )
    if org is None:
        raise NotFoundError("Organization", str(organization_id))
    if max_members is not None and max_members < 0:
        raise ValueError("max_members cannot be negative")
    org.plan = plan
    org.max_members = max_members
    org.updated_at = datetime.now(UTC)
    return org
