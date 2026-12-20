"""How an erased person leaves each organization they belonged to."""

from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from uniffy.core.audit.actions import Action
from uniffy.core.models.login.organization import Organization
from uniffy.core.models.login.organization_member import OrganizationMember, OrganizationRole
from uniffy.core.models.login.user import User
from uniffy.core.search import SearchIndexer
from uniffy.core.storage import ObjectStorage
from uniffy.core.users.erasure import ERASURE_AUDIT_REASON
from uniffy.domains.calls.lifecycle import CallRevocationLifecycle
from uniffy.domains.organizations.lifecycle import (
    OwnershipSuccession,
    enqueue_ownership_received_email,
    finish_organization_deletion_after_commit,
    lock_organization,
    stage_organization_deletion,
    stage_ownership_succession,
)
from uniffy.domains.organizations.operations import OrganizationOperations
from uniffy.domains.organizations.purge import purge_organization
from uniffy.domains.users.deletion.operations import ACCOUNT_DELETION_ORGANIZATION_REASON


@dataclass(frozen=True, slots=True)
class ErasedMembership:
    organization_id: UUID
    role: OrganizationRole
    is_active: bool
    organization_deleted: bool
    # Other members whose account still exists, active or not: someone locked or in their own
    # grace period may return, so what they wrote is never destroyed on someone else's erasure.
    other_people: int


class OrganizationDeparture:
    def __init__(
        self,
        session: AsyncSession,
        *,
        storage: ObjectStorage,
        search_indexer: SearchIndexer,
        call_lifecycle: CallRevocationLifecycle,
    ) -> None:
        self._session = session
        self._storage = storage
        self._search_indexer = search_indexer
        self._call_lifecycle = call_lifecycle

    async def purge_if_still_alone(self, user_id: UUID, organization_id: UUID) -> None:
        """Someone may have joined, or an operator restored it, since this run counted."""
        organization = (
            await self._session.execute(
                select(Organization.deleted_at, Organization.purge_started_at).where(
                    Organization.id == organization_id
                )
            )
        ).one_or_none()
        if organization is None:
            await self._session.commit()
            return
        deleted_at, purge_started_at = organization
        others = (
            await self._session.execute(
                select(func.count())
                .select_from(OrganizationMember)
                .join(User, User.id == OrganizationMember.user_id)
                .where(
                    OrganizationMember.organization_id == organization_id,
                    OrganizationMember.user_id != user_id,
                    OrganizationMember.is_active.is_(True),
                    User.erased_at.is_(None),
                )
            )
        ).scalar_one()
        await self._session.commit()
        if purge_started_at is None and (deleted_at is None or others):
            return
        await purge_organization(
            self._session,
            organization_id,
            storage=self._storage,
            search_indexer=self._search_indexer,
            actor_user_id=user_id,
        )

    async def memberships(self, user_id: UUID) -> list[ErasedMembership]:
        """Past memberships count too: private content outlives a removal and must still go."""
        other_member = aliased(OrganizationMember)
        other_user = aliased(User)

        others = (
            select(func.count())
            .select_from(other_member)
            .join(other_user, other_user.id == other_member.user_id)
            .where(
                other_member.organization_id == OrganizationMember.organization_id,
                other_member.user_id != user_id,
                other_member.is_active.is_(True),
                other_user.erased_at.is_(None),
            )
            .correlate(OrganizationMember)
            .scalar_subquery()
        )
        rows = (
            await self._session.execute(
                select(
                    OrganizationMember,
                    Organization,
                    others,
                )
                .join(Organization, Organization.id == OrganizationMember.organization_id)
                .where(OrganizationMember.user_id == user_id)
                .order_by(OrganizationMember.joined_at, OrganizationMember.id)
            )
        ).all()
        return [
            ErasedMembership(
                organization_id=organization.id,
                role=membership.role,
                is_active=membership.is_active,
                organization_deleted=organization.deleted_at is not None,
                other_people=int(present or 0),
            )
            for membership, organization, present in rows
        ]

    async def delete_abandoned(self, user_id: UUID, organization_id: UUID) -> None:
        organization = await lock_organization(self._session, organization_id)
        if organization.deleted_at is not None:
            return
        member_ids = await stage_organization_deletion(
            self._session,
            organization,
            actor_user_id=user_id,
            reason=ACCOUNT_DELETION_ORGANIZATION_REASON,
            action=Action.ORGANIZATION_DELETED,
        )
        await self._session.commit()
        await finish_organization_deletion_after_commit(
            self._session,
            organization,
            member_ids,
            call_lifecycle=self._call_lifecycle,
            reason=ACCOUNT_DELETION_ORGANIZATION_REASON,
            deleted_by_owner=True,
        )

    async def leave(self, user_id: UUID, organization_id: UUID) -> None:
        membership = (
            await self._session.execute(
                select(OrganizationMember)
                .where(
                    OrganizationMember.user_id == user_id,
                    OrganizationMember.organization_id == organization_id,
                )
                .with_for_update(key_share=True)
                .execution_options(populate_existing=True)
            )
        ).scalar_one_or_none()
        if membership is None or not membership.is_active:
            return
        succession: OwnershipSuccession | None = None
        if membership.role == OrganizationRole.OWNER:
            # The request made the owner hand over to anyone who could take it, so this is
            # someone who joined or came back since, or an account erased again after a restore.
            succession = await stage_ownership_succession(
                self._session,
                org_id=organization_id,
                departing_owner_id=user_id,
                reason=ERASURE_AUDIT_REASON,
            )
            if succession is None:
                # Nobody is left to own it, and member removal refuses an owner.
                membership.is_active = False
                membership.removed_at = datetime.now(UTC)
                membership.removed_by_user_id = user_id
                self._session.add(membership)
                await self._session.commit()
                return
        operations = OrganizationOperations(self._session)
        staged = await operations.stage_member_removal(
            membership, actor_user_id=user_id, action=Action.ORGANIZATION_MEMBER_LEFT
        )
        await self._session.commit()
        await operations.finish_member_removal_after_commit(
            staged,
            actor_user_id=user_id,
            search_indexer=self._search_indexer,
            call_lifecycle=self._call_lifecycle,
        )
        if succession is not None and succession.promoted:
            await enqueue_ownership_received_email(
                self._session,
                org_id=organization_id,
                new_owner_user_id=succession.owner_user_id,
            )
