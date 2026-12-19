"""Run one scheduled account erasure in recorded steps, so an interrupted run resumes."""

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from functools import partial
from typing import Any
from uuid import UUID

from loguru import logger
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from uniffy.core.audit import write_audit_event
from uniffy.core.audit.actions import Action
from uniffy.core.avatars import delete_avatar
from uniffy.core.cache.operations import cache_invalidate_by_tag
from uniffy.core.models.audit.event import AuditResourceType
from uniffy.core.models.calendar.participant import CalendarEventParticipant
from uniffy.core.models.login.account_deletion import (
    OPEN_DELETION_STATUSES,
    AccountDeletion,
    AccountDeletionStatus,
)
from uniffy.core.models.login.invitation import Invitation
from uniffy.core.models.login.organization import Organization
from uniffy.core.models.login.organization_member import OrganizationMember, OrganizationRole
from uniffy.core.models.login.user import User
from uniffy.core.realtime.buffer import UpdateBuffer
from uniffy.core.search import SearchIndexer
from uniffy.core.storage import ObjectStorage
from uniffy.core.users.cache import invalidate_user_profile
from uniffy.core.users.erasure import (
    ERASURE_AUDIT_REASON,
    ErasureScope,
    ErasureServices,
    organization_erasers,
)
from uniffy.domains.calls.lifecycle import CallRevocationLifecycle
from uniffy.domains.directory.projection import UserDirectoryProjection
from uniffy.domains.organizations.lifecycle import (
    finish_organization_deletion_after_commit,
    lock_organization,
    stage_organization_deletion,
    stage_ownership_succession,
)
from uniffy.domains.organizations.operations import OrganizationOperations
from uniffy.domains.organizations.purge import purge_organization
from uniffy.domains.users.deletion.mail import DELETED_TEMPLATE, enqueue_account_mail
from uniffy.domains.users.deletion.operations import ACCOUNT_DELETION_ORGANIZATION_REASON
from uniffy.domains.users.erasure.audit import stage_audit_redaction
from uniffy.domains.users.erasure.labels import scrub_mention_labels
from uniffy.domains.users.erasure.ledger import record_erasure
from uniffy.domains.users.erasure.rows import stage_personal_row_erasure
from uniffy.domains.users.erasure.tombstone import scrub_account
from uniffy.infrastructure.database.session import allow_long_statements

logger = logger.bind(component="users.erasure.pipeline")

_MAX_ERROR_LENGTH = 500
_ORGANIZATION_KEY_PREFIX = "organization:"
_PURGE_PLANNED = ":purge_planned"
_PURGE_DONE = ":purge"


async def _nothing() -> None:
    return None


@dataclass(frozen=True, slots=True)
class _Membership:
    organization_id: UUID
    role: OrganizationRole
    is_active: bool
    organization_deleted: bool
    # Other members whose account still exists, active or not: someone locked or in their own
    # grace period may return, so what they wrote is never destroyed on someone else's erasure.
    other_people: int


@dataclass(slots=True)
class _Run:
    """Plain facts of the request being erased.

    Erasers share the session and may roll it back, which expires every loaded row, so nothing
    here is read from a live row after the claim.
    """

    id: UUID
    user_id: UUID
    delete_authored_content: bool
    progress: dict[str, Any]


class AccountErasure:
    def __init__(
        self,
        session: AsyncSession,
        *,
        storage: ObjectStorage,
        search_indexer: SearchIndexer,
        call_lifecycle: CallRevocationLifecycle,
        buffer: UpdateBuffer,
    ) -> None:
        self._session = session
        self._buffer = buffer
        self._storage = storage
        self._search_indexer = search_indexer
        self._call_lifecycle = call_lifecycle

    async def run(self, deletion_id: UUID, *, budget_seconds: float | None = None) -> bool:
        """False when the request is not due yet or a restore holds its row.

        A run that outlasts its budget stops between two awaits; its recorded steps stay done
        and the next run continues after them.
        """
        deletion = await self._claim(deletion_id)
        if deletion is None:
            return False
        try:
            async with asyncio.timeout(budget_seconds):
                await self._erase(deletion)
        except Exception as exc:
            await self._record_failure(deletion_id, exc)
            raise
        return True

    async def _claim(self, deletion_id: UUID) -> _Run | None:
        """Restore takes the same row lock, so whichever commits first decides the outcome."""
        deletion = (
            await self._session.execute(
                select(AccountDeletion)
                .where(AccountDeletion.id == deletion_id)
                .with_for_update(skip_locked=True)
                .execution_options(populate_existing=True)
            )
        ).scalar_one_or_none()
        now = datetime.now(UTC)
        due = (
            deletion is not None
            and deletion.status in OPEN_DELETION_STATUSES
            and deletion.scheduled_for <= now
        )
        if deletion is None or not due:
            await self._session.rollback()
            return None
        deletion.status = AccountDeletionStatus.ERASING
        deletion.started_at = deletion.started_at or now
        deletion.attempts += 1
        deletion.last_error = None
        self._session.add(deletion)
        run = _Run(
            id=deletion.id,
            user_id=deletion.user_id,
            delete_authored_content=deletion.delete_authored_content,
            progress=dict(deletion.progress),
        )
        await self._session.commit()
        return run

    async def _erase(self, deletion: _Run) -> None:
        user = (
            await self._session.execute(select(User).where(User.id == deletion.user_id))
        ).scalar_one()
        user_id = user.id
        email: str | None = None
        if user.erased_at is None:
            email, avatar_key = user.email, user.avatar_key
            for membership in await self._memberships(user_id):
                await self._settle_organization(deletion, membership)
            await self._resume_purges(deletion)
            await self._step(
                deletion,
                "personal_rows",
                partial(stage_personal_row_erasure, self._session, user_id),
            )
            await self._step(
                deletion, "addresses", partial(self._stage_address_rows, user_id, email)
            )
            await self._step(
                deletion,
                "directory_search",
                partial(
                    UserDirectoryProjection(self._session, self._search_indexer).remove_completely,
                    user_id,
                ),
            )
            if avatar_key:
                await self._step(
                    deletion, "avatar", partial(delete_avatar, self._storage, avatar_key)
                )
            await self._step(
                deletion, "audit", partial(stage_audit_redaction, self._session, user_id, email)
            )
            # Written before the account row changes: a ledger entry for an account that is
            # still intact only makes the next run finish the job.
            await self._step(
                deletion,
                "ledger",
                partial(
                    record_erasure,
                    self._storage,
                    user_id,
                    delete_authored_content=deletion.delete_authored_content,
                ),
            )
        await self._finish(deletion)
        await invalidate_user_profile(user_id)
        await cache_invalidate_by_tag(f"user:{user_id}")
        if email is not None:
            # Only once nothing can fail any more: the person is told what is already true.
            await enqueue_account_mail(
                email=email,
                template=DELETED_TEMPLATE,
                context={},
                deletion_id=deletion.id,
                user_id=user_id,
            )

    async def _settle_organization(self, deletion: _Run, membership: _Membership) -> None:
        key = f"{_ORGANIZATION_KEY_PREFIX}{membership.organization_id}"
        abandoned = (
            membership.is_active
            and membership.role == OrganizationRole.OWNER
            and not membership.organization_deleted
            and membership.other_people == 0
        )
        if abandoned:
            # Everyone else left for good during the grace period; nobody remains to own it.
            await self._step(
                deletion,
                f"{key}:delete",
                partial(
                    self._delete_abandoned_organization,
                    deletion.user_id,
                    membership.organization_id,
                ),
            )
        scope = ErasureScope(
            user_id=deletion.user_id,
            organization_id=membership.organization_id,
            organization_continues=membership.other_people > 0,
            delete_authored_content=deletion.delete_authored_content,
        )
        services = ErasureServices(search_indexer=self._search_indexer, storage=self._storage)
        for name, eraser in organization_erasers().items():
            await self._step(
                deletion, f"{key}:{name}", partial(eraser, self._session, scope, services)
            )
        if membership.is_active:
            await self._step(
                deletion,
                f"{key}:membership",
                partial(self._leave, deletion.user_id, membership.organization_id),
            )
        owned_alone = membership.role == OrganizationRole.OWNER and membership.other_people == 0
        # Whoever deleted it, an organization whose only person is erased has nobody to wait for.
        purged = owned_alone and (abandoned or membership.organization_deleted)
        if not purged:
            await self._step(
                deletion,
                f"{key}:mention_labels",
                partial(
                    scrub_mention_labels,
                    self._session,
                    membership.organization_id,
                    deletion.user_id,
                    buffer=self._buffer,
                ),
            )
        if purged:
            # The purge removes the membership rows this run found the organization through,
            # so the intent is recorded first and an interrupted purge is picked up from it.
            await self._step(deletion, f"{key}{_PURGE_PLANNED}", _nothing)
            await self._step(
                deletion,
                f"{key}{_PURGE_DONE}",
                partial(self._purge_if_still_alone, deletion.user_id, membership.organization_id),
            )

    async def _resume_purges(self, deletion: _Run) -> None:
        for key in list(deletion.progress):
            if not key.endswith(_PURGE_PLANNED):
                continue
            organization_key = key.removesuffix(_PURGE_PLANNED)
            organization_id = UUID(organization_key.removeprefix(_ORGANIZATION_KEY_PREFIX))
            await self._step(
                deletion,
                f"{organization_key}{_PURGE_DONE}",
                partial(self._purge_if_still_alone, deletion.user_id, organization_id),
            )

    async def _purge_if_still_alone(self, user_id: UUID, organization_id: UUID) -> None:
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

    async def _step(
        self,
        deletion: _Run,
        key: str,
        work: Callable[[], Awaitable[object]],
    ) -> None:
        """Work a step only staged commits together with its progress mark."""
        if key in deletion.progress:
            return
        await work()
        row = (
            await self._session.execute(
                select(AccountDeletion)
                .where(AccountDeletion.id == deletion.id)
                .execution_options(populate_existing=True)
            )
        ).scalar_one()
        deletion.progress = {**row.progress, key: datetime.now(UTC).isoformat()}
        row.progress = deletion.progress
        self._session.add(row)
        await self._session.commit()

    async def _memberships(self, user_id: UUID) -> list[_Membership]:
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
            _Membership(
                organization_id=organization.id,
                role=membership.role,
                is_active=membership.is_active,
                organization_deleted=organization.deleted_at is not None,
                other_people=int(present or 0),
            )
            for membership, organization, present in rows
        ]

    async def _delete_abandoned_organization(self, user_id: UUID, organization_id: UUID) -> None:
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

    async def _leave(self, user_id: UUID, organization_id: UUID) -> None:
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
        if membership.role == OrganizationRole.OWNER:
            # The request made the owner hand over to anyone who could take it, so this is
            # someone who joined or came back since, or an account erased again after a restore.
            successor_id = await stage_ownership_succession(
                self._session,
                org_id=organization_id,
                departing_owner_id=user_id,
                reason=ERASURE_AUDIT_REASON,
            )
            if successor_id is None:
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

    async def _stage_address_rows(self, user_id: UUID, email: str) -> None:
        """Rows that hold the address itself instead of a reference to the account."""
        await allow_long_statements(self._session)
        await self._session.execute(delete(Invitation).where(Invitation.email == email))
        await self._session.execute(
            delete(CalendarEventParticipant).where(
                func.lower(CalendarEventParticipant.email) == email.lower()
            )
        )

    async def _finish(self, deletion: _Run) -> None:
        fresh = (
            await self._session.execute(
                select(AccountDeletion)
                .where(AccountDeletion.id == deletion.id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        ).scalar_one()
        locked_user = (
            await self._session.execute(
                select(User)
                .where(User.id == deletion.user_id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        ).scalar_one()
        if locked_user.erased_at is None:
            scrub_account(locked_user)
            self._session.add(locked_user)
            await write_audit_event(
                self._session,
                organization_id=None,
                actor_user_id=fresh.requested_by_user_id,
                action=Action.USER_DELETED,
                resource_type=AuditResourceType.USER,
                resource_id=locked_user.id,
                details={
                    "deletion_id": str(fresh.id),
                    "origin": fresh.origin.value,
                    "requested_at": fresh.requested_at.isoformat(),
                },
            )
        now = datetime.now(UTC)
        fresh.status = AccountDeletionStatus.COMPLETED
        fresh.completed_at = now
        # The finished row outlives the person, so it keeps ids and timestamps only.
        fresh.reason = None
        fresh.progress = {}
        fresh.last_error = None
        fresh.deleted_organization_ids = []
        self._session.add(fresh)
        # Requests the person or an operator cancelled earlier may carry a written reason too.
        await self._session.execute(
            update(AccountDeletion)
            .where(AccountDeletion.user_id == fresh.user_id, AccountDeletion.id != fresh.id)
            .values(reason=None, last_error=None, progress={}, deleted_organization_ids=[])
        )
        await self._session.commit()

    async def _record_failure(self, deletion_id: UUID, exc: Exception) -> None:
        logger.opt(exception=exc).error("account erasure failed", deletion_id=str(deletion_id))
        try:
            await self._session.rollback()
        except Exception:
            # A statement cancelled mid-flight can leave the connection unusable; the error
            # above is logged either way and the next run records its own.
            logger.opt(exception=True).warning("could not record the erasure failure")
            return
        deletion = (
            await self._session.execute(
                select(AccountDeletion).where(AccountDeletion.id == deletion_id)
            )
        ).scalar_one_or_none()
        if deletion is None:
            return
        deletion.last_error = f"{type(exc).__name__}: {exc}"[:_MAX_ERROR_LENGTH]
        self._session.add(deletion)
        await self._session.commit()
