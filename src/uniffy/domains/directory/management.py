"""Which organizations hand a person's account lifecycle to an external directory."""

from uuid import UUID

from sqlalchemy import exists, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.login.organization_member import OrganizationMember
from uniffy.core.models.people.identity import IdentityLink, IdentitySource
from uniffy.core.types import SubjectType
from uniffy.domains.directory.sync.registry import identity_managing_kinds


async def directory_managed_organization_ids(session: AsyncSession, user_id: UUID) -> set[UUID]:
    """Organizations where the person is an active member and a directory owns their account.

    A live source manages every member, linked or not, because its next run decides who stays.
    A paused source still holds the people it already linked: resuming it would bring them back.
    A draft that never linked anyone, and a deleted source, manage no one.
    """
    linked = exists().where(
        IdentityLink.source_id == IdentitySource.id,
        IdentityLink.subject_type == SubjectType.USER,
        IdentityLink.subject_id == user_id,
    )
    rows = await session.execute(
        select(IdentitySource.organization_id)
        .join(
            OrganizationMember,
            (OrganizationMember.organization_id == IdentitySource.organization_id)
            & (OrganizationMember.user_id == user_id)
            & OrganizationMember.is_active.is_(True),
        )
        .where(
            IdentitySource.kind.in_(identity_managing_kinds()),
            or_(IdentitySource.is_active.is_(True), linked),
        )
        .distinct()
    )
    return set(rows.scalars().all())
