"""What deleting an account would do to each organization its owner belongs to."""

from dataclasses import dataclass
from enum import StrEnum
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from uniffy.core.models.login.organization import Organization
from uniffy.core.models.login.organization_member import OrganizationMember, OrganizationRole
from uniffy.core.models.login.user import User


class OrganizationOutcome(StrEnum):
    LEFT = "left"
    DELETED = "deleted"
    TRANSFER_REQUIRED = "transfer_required"


@dataclass(frozen=True, slots=True)
class OrganizationDisposition:
    organization_id: UUID
    name: str
    slug: str
    role: OrganizationRole
    outcome: OrganizationOutcome
    other_active_member_count: int


def outcome_for(
    role: OrganizationRole,
    other_active_member_count: int,
    other_returning_member_count: int = 0,
) -> OrganizationOutcome:
    """Only an owner decides an organization's fate; a member who happens to be alone just leaves.

    A colleague whose account is locked cannot take ownership today but may come back, so the
    organization is neither handed over by choice nor deleted: it passes on when the owner's
    account is erased.
    """
    if role != OrganizationRole.OWNER:
        return OrganizationOutcome.LEFT
    if other_active_member_count > 0:
        return OrganizationOutcome.TRANSFER_REQUIRED
    if other_returning_member_count > 0:
        return OrganizationOutcome.LEFT
    return OrganizationOutcome.DELETED


async def organization_dispositions(
    session: AsyncSession, user_id: UUID
) -> list[OrganizationDisposition]:
    other_member = aliased(OrganizationMember)
    other_user = aliased(User)

    def others(*conditions):
        return (
            select(func.count())
            .select_from(other_member)
            .join(other_user, other_user.id == other_member.user_id)
            .where(
                other_member.organization_id == OrganizationMember.organization_id,
                other_member.user_id != user_id,
                other_member.is_active.is_(True),
                *conditions,
            )
            .correlate(OrganizationMember)
            .scalar_subquery()
        )

    rows = (
        await session.execute(
            select(
                Organization,
                OrganizationMember.role,
                others(other_user.is_active.is_(True)),
                others(other_user.erased_at.is_(None)),
            )
            .join(OrganizationMember, OrganizationMember.organization_id == Organization.id)
            .where(
                OrganizationMember.user_id == user_id,
                OrganizationMember.is_active.is_(True),
                Organization.deleted_at.is_(None),
            )
            .order_by(Organization.name, Organization.id)
        )
    ).all()
    return [
        OrganizationDisposition(
            organization_id=org.id,
            name=org.name,
            slug=org.slug,
            role=role,
            outcome=outcome_for(role, int(active or 0), int(returning or 0)),
            other_active_member_count=int(active or 0),
        )
        for org, role, active, returning in rows
    ]


async def is_last_active_system_admin(session: AsyncSession, user: User) -> bool:
    if not user.is_system_admin:
        return False
    others = (
        await session.execute(
            select(func.count())
            .select_from(User)
            .where(
                User.is_system_admin.is_(True),
                User.is_active.is_(True),
                User.id != user.id,
            )
        )
    ).scalar_one()
    return int(others) == 0
