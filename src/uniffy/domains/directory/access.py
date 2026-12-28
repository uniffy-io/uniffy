from collections.abc import Collection, Mapping
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.login.group import Group, GroupKind
from uniffy.core.models.login.organization_member import OrganizationMember
from uniffy.core.models.login.user import User
from uniffy.core.types import ContentRole, ContentType
from uniffy.domains.permissions.access.subject import AccessSubject
from uniffy.domains.permissions.access.types import (
    ResourceAccessDecision,
    ResourceKey,
    ResourceRowState,
)


async def live_directory_keys(
    session: AsyncSession,
    organization_id: UUID,
    candidates: Mapping[ContentType, Collection[UUID]],
) -> set[ResourceKey]:
    """Active colleagues and teams of the organization; every active member may view each of them."""
    live: set[ResourceKey] = set()
    user_ids = candidates.get(ContentType.USER)
    if user_ids:
        rows = await session.execute(
            select(User.id)
            .join(OrganizationMember, OrganizationMember.user_id == User.id)
            .where(
                User.id.in_(user_ids),
                User.is_active.is_(True),
                OrganizationMember.organization_id == organization_id,
                OrganizationMember.is_active.is_(True),
            )
        )
        live.update(ResourceKey(ContentType.USER, user_id) for user_id in rows.scalars())
    team_ids = candidates.get(ContentType.TEAM)
    if team_ids:
        rows = await session.execute(
            select(Group.id).where(
                Group.id.in_(team_ids),
                Group.organization_id == organization_id,
                Group.kind == GroupKind.TEAM,
            )
        )
        live.update(ResourceKey(ContentType.TEAM, team_id) for team_id in rows.scalars())
    return live


async def resolve_directory_resources(
    session: AsyncSession,
    subject: AccessSubject,
    candidates: Mapping[ContentType, Collection[UUID]],
) -> dict[ResourceKey, ResourceAccessDecision]:
    live_keys = (
        await live_directory_keys(session, subject.organization_id, candidates)
        if subject.is_active_member
        else set()
    )
    decisions: dict[ResourceKey, ResourceAccessDecision] = {}
    for content_type in (ContentType.USER, ContentType.TEAM):
        for content_id in candidates.get(content_type, ()):
            key = ResourceKey(content_type, content_id)
            live = key in live_keys
            decisions[key] = ResourceAccessDecision(
                key=key,
                row_state=ResourceRowState.LIVE if live else ResourceRowState.MISSING,
                can_view=live,
                role=ContentRole.VIEWER if live else None,
            )
    return decisions
