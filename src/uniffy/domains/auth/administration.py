"""Who may administer another person's account inside one organization."""

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.auth.membership import get_active_membership
from uniffy.core.errors import MembershipRequiredError, NotFoundError, PermissionDeniedError
from uniffy.core.models.login.organization_member import OrganizationMember, OrganizationRole


async def require_member_administrator(
    session: AsyncSession,
    *,
    actor_user_id: UUID,
    organization_id: UUID,
    target_user_id: UUID,
    action: str,
) -> None:
    """Admits an OWNER or ADMIN; a deactivated target still counts, its devices keep their data."""
    actor = await get_active_membership(session, actor_user_id, organization_id)
    if actor is None:
        raise MembershipRequiredError(action, "organization")
    if actor.role not in (OrganizationRole.OWNER, OrganizationRole.ADMIN):
        raise PermissionDeniedError(action, "organization")

    target = await session.execute(
        select(OrganizationMember.id).where(
            OrganizationMember.user_id == target_user_id,
            OrganizationMember.organization_id == organization_id,
        )
    )
    if target.scalar_one_or_none() is None:
        raise NotFoundError("OrganizationMember", str(target_user_id))
