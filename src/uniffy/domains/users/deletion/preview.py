"""What deleting an account would do to each organization its owner belongs to."""

from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from enum import StrEnum
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from uniffy.core.models.integrations import IntegrationConnection
from uniffy.core.models.login.organization import Organization
from uniffy.core.models.login.organization_member import OrganizationMember, OrganizationRole
from uniffy.core.models.login.user import User
from uniffy.domains.billing.lifecycle import paid_organization_ids
from uniffy.domains.directory.management import directory_managed_organization_ids
from uniffy.domains.organizations.security import SecurityOperations


class OrganizationOutcome(StrEnum):
    LEFT = "left"
    DELETED = "deleted"
    TRANSFER_REQUIRED = "transfer_required"
    DIRECTORY_MANAGED = "directory_managed"


@dataclass(frozen=True, slots=True)
class OrganizationDisposition:
    organization_id: UUID
    name: str
    slug: str
    role: OrganizationRole
    outcome: OrganizationOutcome
    other_active_member_count: int


@dataclass(frozen=True, slots=True)
class OrganizationConsequences:
    """What the deletion means inside one organization, beyond how the person leaves it."""

    disposition: OrganizationDisposition
    # Never true for an organization the deletion takes along: nothing is kept there.
    authored_content_kept: bool
    paid_plan_ends: bool
    # Names of the connections that go on running on the person's own credential.
    integration_connections: tuple[str, ...]


def outcome_for(
    role: OrganizationRole,
    other_active_member_count: int,
    other_returning_member_count: int = 0,
    *,
    other_active_owner_count: int = 0,
    directory_managed: bool = False,
) -> OrganizationOutcome:
    """Only an owner decides an organization's fate; a member who happens to be alone just leaves.

    A directory that manages the membership outranks everything: the account in that
    organization is the directory's to remove. A co-owner who stays keeps the organization, so
    nobody has to be chosen. A colleague whose account is locked cannot take ownership today but
    may come back, so the organization is neither handed over by choice nor deleted: it passes on
    when the owner's account is erased.
    """
    if directory_managed:
        return OrganizationOutcome.DIRECTORY_MANAGED
    if role != OrganizationRole.OWNER or other_active_owner_count > 0:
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
                others(
                    other_user.is_active.is_(True),
                    other_member.role == OrganizationRole.OWNER,
                ),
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
    managed = await directory_managed_organization_ids(session, user_id) if rows else set()
    return [
        OrganizationDisposition(
            organization_id=org.id,
            name=org.name,
            slug=org.slug,
            role=role,
            outcome=outcome_for(
                role,
                int(active or 0),
                int(returning or 0),
                other_active_owner_count=int(owners or 0),
                directory_managed=org.id in managed,
            ),
            other_active_member_count=int(active or 0),
        )
        for org, role, active, returning, owners in rows
    ]


async def organization_consequences(
    session: AsyncSession, user_id: UUID, dispositions: Sequence[OrganizationDisposition]
) -> list[OrganizationConsequences]:
    connections = await _integration_connection_names(session, user_id)
    ending = [
        item.organization_id for item in dispositions if item.outcome == OrganizationOutcome.DELETED
    ]
    paid = await paid_organization_ids(session, ending)
    security = SecurityOperations(session)
    return [
        OrganizationConsequences(
            disposition=item,
            authored_content_kept=(
                item.outcome != OrganizationOutcome.DELETED
                and not (await security.get(item.organization_id)).authored_content_erasure_allowed
            ),
            paid_plan_ends=item.organization_id in paid,
            integration_connections=tuple(connections.get(item.organization_id, ())),
        )
        for item in dispositions
    ]


async def _integration_connection_names(
    session: AsyncSession, user_id: UUID
) -> dict[UUID, list[str]]:
    rows = await session.execute(
        select(IntegrationConnection.organization_id, IntegrationConnection.name)
        .where(IntegrationConnection.created_by == user_id)
        .order_by(IntegrationConnection.name)
    )
    names: defaultdict[UUID, list[str]] = defaultdict(list)
    for organization_id, name in rows:
        names[organization_id].append(name)
    return names


async def former_organization_names(session: AsyncSession, user_id: UUID) -> list[str]:
    """Organizations the person left or was removed from; what they made there is not theirs."""
    rows = await session.execute(
        select(Organization.name)
        .join(OrganizationMember, OrganizationMember.organization_id == Organization.id)
        .where(
            OrganizationMember.user_id == user_id,
            OrganizationMember.is_active.is_(False),
            Organization.deleted_at.is_(None),
        )
        .order_by(Organization.name, Organization.id)
    )
    return list(rows.scalars().all())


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
