"""How an erased person leaves each organization they belonged to."""

from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import func, select, true
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from uniffy.core.audit.actions import Action
from uniffy.core.errors import UnavailableError
from uniffy.core.models.login.organization import Organization
from uniffy.core.models.login.organization_member import OrganizationMember, OrganizationRole
from uniffy.core.models.login.user import User
from uniffy.core.search import SearchIndexer
from uniffy.core.storage import ObjectStorage
from uniffy.core.users.erasure import ERASURE_AUDIT_REASON
from uniffy.domains.billing.lifecycle import queue_billing_contact_sync
from uniffy.domains.calls.lifecycle import CallRevocationLifecycle
from uniffy.domains.chat.cleanup import ChatMembershipCleanup
from uniffy.domains.organizations.lifecycle import (
    enqueue_ownership_received_email,
    finish_organization_deletion_after_commit,
    lock_organization,
    stage_organization_deletion,
    stage_ownership_succession,
)
from uniffy.domains.organizations.operations import OrganizationOperations, StagedMemberRemoval
from uniffy.domains.organizations.purge import purge_organization
from uniffy.domains.users.deletion.effects import ACCOUNT_DELETION_ORGANIZATION_REASON

# Facts of a departure, recorded with the step that committed it so its effects survive a crash.
_MEMBER_IDS = "member_ids"
_PREVIOUS_ROLE = "previous_role"
_CHANNEL_IDS = "channel_ids"
_PRIVATE_CHANNEL_IDS = "private_channel_ids"
_SELF_CONVERSATION_IDS = "self_conversation_ids"
_OWNER_ID = "owner_id"
_OWNER_PROMOTED = "owner_promoted"


class OwnerNotNotifiedError(UnavailableError):
    """The queue refused the mail to the person who now owns the organization."""


@dataclass(frozen=True, slots=True)
class ErasedMembership:
    organization_id: UUID
    role: OrganizationRole
    is_active: bool
    organization_deleted: bool
    # Other members whose account still exists, active or not: someone locked or in their own
    # grace period may return, so what they wrote is never destroyed on someone else's erasure.
    other_people: int

    @property
    def owned_alone(self) -> bool:
        return self.role == OrganizationRole.OWNER and self.other_people == 0


def _ids(values: tuple[UUID, ...] | list[UUID]) -> list[str]:
    return [str(value) for value in values]


def _uuids(values: list[str]) -> tuple[UUID, ...]:
    return tuple(UUID(value) for value in values)


class OrganizationDeparture:
    """Every ``stage_*`` returns the facts its ``finish_*`` needs, or None when nothing follows."""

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
        others = await self._others(user_id, organization_id)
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

    async def _others(self, user_id: UUID, organization_id: UUID) -> int:
        return (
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

    async def memberships(
        self, user_id: UUID, organization_id: UUID | None = None
    ) -> list[ErasedMembership]:
        """Past memberships count too: personal data outlives a removal and must still go."""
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
                .where(
                    OrganizationMember.user_id == user_id,
                    true()
                    if organization_id is None
                    else OrganizationMember.organization_id == organization_id,
                )
                .order_by(OrganizationMember.joined_at, OrganizationMember.id)
                .execution_options(populate_existing=True)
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

    async def stage_abandoned_deletion(
        self, user_id: UUID, organization_id: UUID
    ) -> dict[str, Any] | None:
        """Joining takes the same organization lock, so nobody arrives between count and deletion."""
        organization = await lock_organization(self._session, organization_id)
        if organization.deleted_at is not None or await self._others(user_id, organization_id):
            return None
        member_ids = await stage_organization_deletion(
            self._session,
            organization,
            actor_user_id=user_id,
            reason=ACCOUNT_DELETION_ORGANIZATION_REASON,
            action=Action.ORGANIZATION_DELETED,
        )
        return {_MEMBER_IDS: _ids(member_ids)}

    async def finish_abandoned_deletion(
        self, organization_id: UUID, facts: dict[str, Any] | None
    ) -> None:
        if facts is None:
            return
        organization = await self._session.get(Organization, organization_id)
        if organization is None:
            return
        await finish_organization_deletion_after_commit(
            self._session,
            organization,
            list(_uuids(facts[_MEMBER_IDS])),
            call_lifecycle=self._call_lifecycle,
            reason=ACCOUNT_DELETION_ORGANIZATION_REASON,
            deleted_by_owner=True,
        )

    async def stage_leaving(self, user_id: UUID, organization_id: UUID) -> dict[str, Any] | None:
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
            return None
        owner: dict[str, Any] = {}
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
                return None
            owner = {
                _OWNER_ID: str(succession.owner_user_id),
                _OWNER_PROMOTED: succession.promoted,
            }
        staged = await OrganizationOperations(self._session).stage_member_removal(
            membership, actor_user_id=user_id, action=Action.ORGANIZATION_MEMBER_LEFT
        )
        return {
            _PREVIOUS_ROLE: staged.previous_role.value,
            _CHANNEL_IDS: _ids(staged.chat_cleanup.channel_ids),
            _PRIVATE_CHANNEL_IDS: _ids(staged.chat_cleanup.private_channel_ids),
            _SELF_CONVERSATION_IDS: _ids(staged.chat_cleanup.deleted_self_dm_ids),
            **owner,
        }

    async def finish_leaving(
        self, user_id: UUID, organization_id: UUID, facts: dict[str, Any] | None
    ) -> None:
        if facts is None:
            return
        await OrganizationOperations(self._session).finish_member_removal_after_commit(
            StagedMemberRemoval(
                previous_role=OrganizationRole(facts[_PREVIOUS_ROLE]),
                chat_cleanup=ChatMembershipCleanup(
                    channel_ids=_uuids(facts[_CHANNEL_IDS]),
                    private_channel_ids=_uuids(facts[_PRIVATE_CHANNEL_IDS]),
                    deleted_self_dm_ids=_uuids(facts[_SELF_CONVERSATION_IDS]),
                ),
                target_user_id=user_id,
                org_id=organization_id,
            ),
            actor_user_id=user_id,
            search_indexer=self._search_indexer,
            call_lifecycle=self._call_lifecycle,
        )

    async def welcome_owner(self, organization_id: UUID, facts: dict[str, Any] | None) -> None:
        """Whoever owns it now gets its receipts, and hears of it if nobody had asked them."""
        if facts is None or _OWNER_ID not in facts:
            return
        await queue_billing_contact_sync(self._session, organization_id)
        if not facts[_OWNER_PROMOTED]:
            return
        queued = await enqueue_ownership_received_email(
            self._session,
            org_id=organization_id,
            new_owner_user_id=UUID(facts[_OWNER_ID]),
        )
        if queued is False:
            raise OwnerNotNotifiedError("The queue refused the mail to the new owner")
