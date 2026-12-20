"""Scheduling and cancelling the erasure of an account."""

import os
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from uuid import UUID

from loguru import logger
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.audit import write_audit_event
from uniffy.core.audit.actions import Action
from uniffy.core.auth.sessions import (
    RevokedAccess,
    finish_revoke_all_access_after_commit,
    stage_revoke_all_access,
)
from uniffy.core.config.account_deletion import resolve_account_deletion_grace
from uniffy.core.errors import AuthenticationError, NotFoundError
from uniffy.core.jobs import enqueue_job_reconnecting
from uniffy.core.models.audit.event import AuditResourceType
from uniffy.core.models.login.account_deletion import (
    OPEN_DELETION_STATUSES,
    AccountDeletion,
    AccountDeletionOrigin,
    AccountDeletionStatus,
)
from uniffy.core.models.login.organization import Organization
from uniffy.core.models.login.organization_member import OrganizationMember
from uniffy.core.models.login.user import User
from uniffy.core.users.cache import invalidate_user_profile
from uniffy.core.users.deletion import restorable_by_owner
from uniffy.domains.auth.reauth import (
    second_factor_required,
    verify_reauthentication,
    verify_second_factor,
)
from uniffy.domains.calls.lifecycle import CallEvictionReason, CallRevocationLifecycle
from uniffy.domains.directory.projection import invalidate_directory
from uniffy.domains.organizations.lifecycle import (
    finish_organization_deletion_after_commit,
    lock_organization,
    stage_organization_deletion,
    stage_organization_restore,
)
from uniffy.domains.users.deletion.errors import (
    AccountDeletionNotCancellableError,
    DirectoryManagedAccountError,
    LastSystemAdminError,
    OrganizationOwnershipBlocksDeletionError,
)
from uniffy.domains.users.deletion.mail import (
    CANCELLED_TEMPLATE,
    SCHEDULED_TEMPLATE,
    enqueue_account_mail,
    format_mail_date,
)
from uniffy.domains.users.deletion.preview import (
    OrganizationDisposition,
    OrganizationOutcome,
    is_last_active_system_admin,
    organization_dispositions,
)
from uniffy.domains.users.jobs.contracts import ERASE_DUE_ACCOUNTS

logger = logger.bind(component="users.deletion.operations")

_OPERATOR_COUNT_LOCK = "users:last-system-admin"
ACCOUNT_DELETION_ORGANIZATION_REASON = "Deleted with the owner's account"
ACCOUNT_RESTORE_ORGANIZATION_REASON = "Restored with the owner's account"


@dataclass(frozen=True, slots=True)
class DeletionPreview:
    organizations: list[OrganizationDisposition]
    grace_days: int
    scheduled_for: datetime
    second_factor_required: bool
    password_set: bool
    last_system_admin: bool


@dataclass(frozen=True, slots=True)
class _StagedDeletion:
    deletion: AccountDeletion
    user_id: UUID
    email: str
    revoked: RevokedAccess
    deleted_organizations: list[tuple[Organization, list[UUID]]]
    grace_days: int


async def _run_after_commit(effect: str, step: Callable[[], Awaitable[None]]) -> None:
    """The deletion is already committed, so one failed effect must not skip the others."""
    try:
        await step()
    except Exception:
        logger.opt(exception=True).warning("account deletion effect failed", effect=effect)


async def _enqueue_due_erasure() -> None:
    """The hourly schedule erases the account anyway when the queue is unavailable."""
    await enqueue_job_reconnecting(ERASE_DUE_ACCOUNTS)


class AccountDeletionOperations:
    def __init__(self, session: AsyncSession, call_lifecycle: CallRevocationLifecycle) -> None:
        self._session = session
        self._call_lifecycle = call_lifecycle

    async def preview(self, user_id: UUID) -> DeletionPreview:
        user = await self._load_user(user_id)
        grace = await resolve_account_deletion_grace(self._session)
        return DeletionPreview(
            organizations=await organization_dispositions(self._session, user.id),
            grace_days=grace.days,
            scheduled_for=datetime.now(UTC) + timedelta(days=grace.days),
            second_factor_required=await second_factor_required(
                self._session, user, self._call_lifecycle
            ),
            password_set=bool(user.hashed_password),
            last_system_admin=await is_last_active_system_admin(self._session, user),
        )

    async def request_own_deletion(
        self,
        user_id: UUID,
        *,
        password: str,
        second_factor_code: str | None,
        second_factor_method: str | None,
        delete_authored_content: bool,
    ) -> AccountDeletion:
        unlocked = await self._load_user(user_id)
        # A repeated submit finds the request it already made, even with a spent recovery code.
        existing = await self._open_deletion(unlocked.id)
        if existing is not None:
            return existing
        # Re-authentication may commit (a spent recovery code), which would release the row lock
        # and the operator count lock, so it runs before either is taken. That also keeps the
        # password and recovery code hashing out of a held row lock.
        await verify_reauthentication(
            self._session,
            unlocked,
            password=password,
            second_factor_code=second_factor_code,
            second_factor_method=second_factor_method,
            call_lifecycle=self._call_lifecycle,
        )
        user = await self._lock_user(user_id)
        existing = await self._open_deletion(user.id)
        if existing is not None:
            return existing
        await self._require_deletable(user)
        grace = await resolve_account_deletion_grace(self._session)
        return await self._schedule(
            user,
            requested_by_user_id=user.id,
            origin=AccountDeletionOrigin.SELF,
            reason=None,
            grace_days=grace.days,
            delete_authored_content=delete_authored_content,
        )

    async def schedule_for_user(
        self,
        target_user_id: UUID,
        *,
        operator_user_id: UUID,
        reason: str,
        skip_grace: bool,
        delete_authored_content: bool,
    ) -> AccountDeletion:
        """The caller has already established that the actor is a platform operator."""
        user = await self._lock_user(target_user_id)
        existing = await self._open_deletion(user.id)
        if existing is not None:
            return existing
        await self._require_deletable(user)
        grace = await resolve_account_deletion_grace(self._session)
        return await self._schedule(
            user,
            requested_by_user_id=operator_user_id,
            origin=AccountDeletionOrigin.OPERATOR,
            reason=reason,
            grace_days=0 if skip_grace else grace.days,
            delete_authored_content=delete_authored_content,
        )

    async def restore_by_owner(
        self,
        user_id: UUID,
        *,
        token_version: int,
        second_factor_code: str | None,
        second_factor_method: str | None,
    ) -> AccountDeletion:
        """The restore token carries the version it was minted for; a later revocation voids it.

        A voided token is an authentication failure, so a client retries by signing in again
        instead of reading it as a deletion that can no longer be undone. The token proves the
        password only, so an account with two factor authentication proves the second one here:
        undoing a deletion asks for what requesting it asked for.
        """
        user = await self._load_user(user_id)
        if int(user.token_version or 0) != token_version:
            raise AuthenticationError("sign in again to restore the account")
        await verify_second_factor(
            self._session,
            user,
            second_factor_code=second_factor_code,
            second_factor_method=second_factor_method,
            call_lifecycle=self._call_lifecycle,
        )
        return await self.cancel(user_id, actor_user_id=user_id, by_operator=False)

    async def cancel(
        self,
        user_id: UUID,
        *,
        actor_user_id: UUID,
        by_operator: bool,
        reason: str | None = None,
    ) -> AccountDeletion:
        deletion = (
            await self._session.execute(
                select(AccountDeletion)
                .where(
                    AccountDeletion.user_id == user_id,
                    AccountDeletion.status.in_(OPEN_DELETION_STATUSES),
                )
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        ).scalar_one_or_none()
        if deletion is None:
            raise NotFoundError("Account deletion", str(user_id))
        if deletion.status != AccountDeletionStatus.PENDING:
            raise AccountDeletionNotCancellableError
        if not by_operator and not restorable_by_owner(deletion):
            raise AccountDeletionNotCancellableError(
                "Only a platform operator can restore this account"
            )

        user = await self._lock_user(user_id)
        now = datetime.now(UTC)
        deletion.status = AccountDeletionStatus.CANCELLED
        deletion.cancelled_at = now
        deletion.cancelled_by_user_id = actor_user_id
        user.is_active = deletion.was_active
        self._session.add(deletion)
        self._session.add(user)

        restored: list[str] = []
        for raw_id in deletion.deleted_organization_ids:
            try:
                org = await lock_organization(self._session, UUID(raw_id))
            except NotFoundError:
                continue
            # An organization someone else deleted again in the meantime is not this request's.
            if org.deleted_at is None or org.deletion_reason != ACCOUNT_DELETION_ORGANIZATION_REASON:
                continue
            await stage_organization_restore(
                self._session,
                org,
                actor_user_id=actor_user_id,
                reason=ACCOUNT_RESTORE_ORGANIZATION_REASON,
            )
            restored.append(raw_id)

        await write_audit_event(
            self._session,
            organization_id=None,
            actor_user_id=actor_user_id,
            action=Action.USER_DELETION_CANCELLED,
            resource_type=AuditResourceType.USER,
            resource_id=user.id,
            details={
                "deletion_id": str(deletion.id),
                "by_operator": by_operator,
                "reason": (reason or "").strip() or None,
                "restored_organization_ids": restored,
            },
        )
        email, active = user.email, user.is_active
        await self._session.commit()

        await _run_after_commit("profile_cache", lambda: invalidate_user_profile(user_id))
        await _run_after_commit("directories", lambda: self._invalidate_directories(user_id))
        await enqueue_account_mail(
            email=email,
            template=CANCELLED_TEMPLATE,
            context={"by_operator": by_operator, "active": active},
            deletion_id=deletion.id,
            user_id=user_id,
        )
        return deletion

    async def _schedule(
        self,
        user: User,
        *,
        requested_by_user_id: UUID,
        origin: AccountDeletionOrigin,
        reason: str | None,
        grace_days: int,
        delete_authored_content: bool,
    ) -> AccountDeletion:
        # A rollback expires the row, so the id is read while it is still loaded.
        user_id = user.id
        try:
            staged = await self._stage(
                user,
                requested_by_user_id=requested_by_user_id,
                origin=origin,
                reason=reason,
                grace_days=grace_days,
                delete_authored_content=delete_authored_content,
            )
            await self._session.commit()
        except IntegrityError:
            # A concurrent request holds the one open deletion this account may have.
            await self._session.rollback()
            existing = await self._open_deletion(user_id)
            if existing is None:
                raise
            return existing
        await self._finish_after_commit(staged, by_operator=origin == AccountDeletionOrigin.OPERATOR)
        return staged.deletion

    async def _stage(
        self,
        user: User,
        *,
        requested_by_user_id: UUID,
        origin: AccountDeletionOrigin,
        reason: str | None,
        grace_days: int,
        delete_authored_content: bool,
    ) -> _StagedDeletion:
        deleted_organizations = await self._stage_sole_member_organizations(
            user, actor_user_id=requested_by_user_id
        )
        now = datetime.now(UTC)
        deletion = AccountDeletion(
            user_id=user.id,
            status=AccountDeletionStatus.PENDING,
            origin=origin,
            requested_by_user_id=requested_by_user_id,
            reason=(reason or "").strip() or None,
            was_active=user.is_active,
            delete_authored_content=delete_authored_content,
            deleted_organization_ids=[str(org.id) for org, _ in deleted_organizations],
            requested_at=now,
            scheduled_for=now + timedelta(days=grace_days),
        )
        self._session.add(deletion)

        email = user.email
        user.is_active = False
        # Other devices hold caches encrypted under the old seed; without it they are unreadable.
        user.cache_key_seed = os.urandom(32)
        revoked = await stage_revoke_all_access(self._session, user)

        await write_audit_event(
            self._session,
            organization_id=None,
            actor_user_id=requested_by_user_id,
            action=Action.USER_DELETION_REQUESTED,
            resource_type=AuditResourceType.USER,
            resource_id=user.id,
            details={
                "deletion_id": str(deletion.id),
                "origin": origin.value,
                "reason": deletion.reason,
                "grace_days": grace_days,
                "scheduled_for": deletion.scheduled_for.isoformat(),
                "delete_authored_content": delete_authored_content,
                "deleted_organization_ids": deletion.deleted_organization_ids,
            },
        )
        await self._session.flush()
        return _StagedDeletion(
            deletion=deletion,
            user_id=user.id,
            email=email,
            revoked=revoked,
            deleted_organizations=deleted_organizations,
            grace_days=grace_days,
        )

    async def _stage_sole_member_organizations(
        self, user: User, *, actor_user_id: UUID
    ) -> list[tuple[Organization, list[UUID]]]:
        candidates = [
            item
            for item in await organization_dispositions(self._session, user.id)
            if item.outcome == OrganizationOutcome.DELETED
        ]
        locked = [
            await lock_organization(self._session, item.organization_id) for item in candidates
        ]
        # Someone may have joined, or a directory taken over, while the request waited for the locks.
        await self._require_no_organization_block(user.id)

        staged: list[tuple[Organization, list[UUID]]] = []
        for org in locked:
            if org.deleted_at is not None:
                continue
            member_ids = await stage_organization_deletion(
                self._session,
                org,
                actor_user_id=actor_user_id,
                reason=ACCOUNT_DELETION_ORGANIZATION_REASON,
                action=Action.ORGANIZATION_DELETED,
            )
            staged.append((org, member_ids))
        return staged

    async def _finish_after_commit(self, staged: _StagedDeletion, *, by_operator: bool) -> None:
        await _run_after_commit(
            "revoke_access", lambda: finish_revoke_all_access_after_commit(staged.revoked)
        )
        await _run_after_commit(
            "evict_calls",
            lambda: self._call_lifecycle.evict_user(
                self._session,
                staged.user_id,
                reason=CallEvictionReason.USER_DEACTIVATED,
            ),
        )
        await _run_after_commit("directories", lambda: self._invalidate_directories(staged.user_id))
        for org, member_ids in staged.deleted_organizations:
            await _run_after_commit(
                "organization_deletion",
                lambda org=org, member_ids=member_ids: finish_organization_deletion_after_commit(
                    self._session,
                    org,
                    member_ids,
                    call_lifecycle=self._call_lifecycle,
                    reason=ACCOUNT_DELETION_ORGANIZATION_REASON,
                    deleted_by_owner=True,
                ),
            )
        if staged.deletion.scheduled_for <= datetime.now(UTC):
            await _run_after_commit("prompt_erasure", _enqueue_due_erasure)
        await enqueue_account_mail(
            email=staged.email,
            template=SCHEDULED_TEMPLATE,
            context={
                "by_operator": by_operator,
                "grace_days": staged.grace_days,
                "restorable": restorable_by_owner(staged.deletion),
                "scheduled_for": format_mail_date(staged.deletion.scheduled_for),
                "deleted_organizations": ", ".join(
                    org.name for org, _ in staged.deleted_organizations
                ),
            },
            deletion_id=staged.deletion.id,
            user_id=staged.user_id,
        )

    async def _invalidate_directories(self, user_id: UUID) -> None:
        """People pages and the org chart are cached per organization and list active accounts."""
        organization_ids = (
            (
                await self._session.execute(
                    select(OrganizationMember.organization_id).where(
                        OrganizationMember.user_id == user_id,
                        OrganizationMember.is_active.is_(True),
                    )
                )
            )
            .scalars()
            .all()
        )
        for organization_id in organization_ids:
            await invalidate_directory(organization_id)

    async def _require_deletable(self, user: User) -> None:
        await self._require_no_organization_block(user.id)
        if user.is_system_admin:
            # Two operators leaving at the same moment would each count the other as staying.
            await self._session.execute(
                select(func.pg_advisory_xact_lock(func.hashtextextended(_OPERATOR_COUNT_LOCK, 0)))
            )
        if await is_last_active_system_admin(self._session, user):
            raise LastSystemAdminError

    async def _require_no_organization_block(self, user_id: UUID) -> None:
        """Operators are held to this as well: the tenant's directory, not the platform, decides."""
        dispositions = await organization_dispositions(self._session, user_id)
        managed = [
            item.name
            for item in dispositions
            if item.outcome == OrganizationOutcome.DIRECTORY_MANAGED
        ]
        if managed:
            raise DirectoryManagedAccountError(managed)
        blocked = [
            item.name
            for item in dispositions
            if item.outcome == OrganizationOutcome.TRANSFER_REQUIRED
        ]
        if blocked:
            raise OrganizationOwnershipBlocksDeletionError(blocked)

    async def _open_deletion(self, user_id: UUID) -> AccountDeletion | None:
        return (
            await self._session.execute(
                select(AccountDeletion).where(
                    AccountDeletion.user_id == user_id,
                    AccountDeletion.status.in_(OPEN_DELETION_STATUSES),
                )
            )
        ).scalar_one_or_none()

    async def _load_user(self, user_id: UUID) -> User:
        user = (
            await self._session.execute(select(User).where(User.id == user_id))
        ).scalar_one_or_none()
        if user is None or user.erased_at is not None:
            raise NotFoundError("User", str(user_id))
        return user

    async def _lock_user(self, user_id: UUID) -> User:
        user = (
            await self._session.execute(
                select(User)
                .where(User.id == user_id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        ).scalar_one_or_none()
        if user is None or user.erased_at is not None:
            raise NotFoundError("User", str(user_id))
        return user
