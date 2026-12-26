"""Bring the database back in line with the deletion ledger after a backup was restored."""

from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime
from itertools import batched
from uuid import UUID

from loguru import logger
from sqlalchemy import String, cast, select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.audit import write_audit_event
from uniffy.core.audit.actions import Action
from uniffy.core.auth.sessions import finish_revoke_all_access_after_commit, stage_revoke_all_access
from uniffy.core.errors import FailedPreconditionError, NotFoundError
from uniffy.core.models.audit.event import AuditEvent, AuditResourceType
from uniffy.core.models.login.account_deletion import (
    OPEN_DELETION_STATUSES,
    AccountDeletion,
    AccountDeletionOrigin,
    AccountDeletionStatus,
)
from uniffy.core.models.login.user import User
from uniffy.core.storage import ObjectStorage
from uniffy.core.users.deletion import lock_open_account_deletion, open_account_deletion
from uniffy.domains.calls.lifecycle import CallRevocationLifecycle
from uniffy.domains.users.deletion.operations import AccountDeletionOperations
from uniffy.domains.users.deletion.trail import stage_hold_event
from uniffy.domains.users.erasure.ledger import (
    Ledger,
    LostRequest,
    forget_hold,
    forget_request,
    read_ledger,
    read_request,
    record_cancellation,
    record_erasure,
    record_hold,
    record_request,
    recorded_authored_choice,
)

logger = logger.bind(component="users.erasure.restore")

REAPPLIED_REASON = "Erasure re-applied after the database was restored"
RECREATED_REASON = "Request recreated after the database was restored"
_CANCELLED_REASON = "Cancelled before the database was restored"
REHELD_REASON = "On hold before the database was restored"
# The driver refuses a statement with more than 32767 bound values.
_LOOKUP_BATCH = 5000


@dataclass(frozen=True, slots=True)
class LedgerOutcome:
    cancelled: int = 0
    reapplied: int = 0
    recreated: int = 0
    held: int = 0


async def reconcile_with_ledger(
    session: AsyncSession, storage: ObjectStorage, *, call_lifecycle: CallRevocationLifecycle
) -> LedgerOutcome:
    """Runs before anything is erased: what the ledger knows and the database forgot comes first,
    and only then is the database's own state recorded.
    """
    ledger = await read_ledger(storage)
    outcome = LedgerOutcome(
        cancelled=await _repeat_cancellations(session, ledger, call_lifecycle),
        reapplied=await _reschedule_resurrected(session, storage, ledger),
        recreated=await _recreate_lost_requests(session, storage, ledger),
        held=await _repeat_holds(session, ledger),
    )
    await _record_current_state(session, storage, ledger)
    if outcome != LedgerOutcome():
        logger.warning(
            "account deletions were changed to match the ledger",
            cancelled=outcome.cancelled,
            reapplied=outcome.reapplied,
            recreated=outcome.recreated,
            held=outcome.held,
        )
    return outcome


async def repeat_cancellation(
    session: AsyncSession, user_id: UUID, *, call_lifecycle: CallRevocationLifecycle
) -> None:
    """Restore the account the way its cancellation did before the backup came back."""
    await AccountDeletionOperations(session, call_lifecycle).cancel(
        user_id,
        actor_user_id=user_id,
        by_operator=False,
        reason=_CANCELLED_REASON,
        repeated=True,
    )


async def _repeat_cancellations(
    session: AsyncSession, ledger: Ledger, call_lifecycle: CallRevocationLifecycle
) -> int:
    withdrawn: list[UUID] = []
    for ids in batched(ledger.cancelled_requests, _LOOKUP_BATCH, strict=False):
        rows = await session.execute(
            select(AccountDeletion.user_id).where(
                AccountDeletion.id.in_(ids),
                AccountDeletion.status == AccountDeletionStatus.PENDING,
            )
        )
        withdrawn.extend(rows.scalars())
    await session.commit()
    repeated = 0
    for user_id in withdrawn:
        if user_id in ledger.erased_accounts:
            # Deleted again later and erased; that deletion is applied below.
            continue
        try:
            await repeat_cancellation(session, user_id, call_lifecycle=call_lifecycle)
        except NotFoundError, FailedPreconditionError:
            # Settled by someone else in the meantime.
            await session.rollback()
            continue
        repeated += 1
    return repeated


async def _reschedule_resurrected(
    session: AsyncSession, storage: ObjectStorage, ledger: Ledger
) -> int:
    """An account the ledger calls erased but the database holds intact came back with a backup."""
    rescheduled = 0
    for user_id in await _intact_accounts(session, ledger.erased_accounts):
        choice = await recorded_authored_choice(storage, user_id)
        rescheduled += await _reschedule(session, user_id, delete_authored_content=choice)
    return rescheduled


async def _reschedule(
    session: AsyncSession, user_id: UUID, *, delete_authored_content: bool
) -> bool:
    now = datetime.now(UTC)
    # The request before the account, the order a cancellation locks them in.
    deletion = await lock_open_account_deletion(session, user_id)
    user = await _lock_intact_account(session, user_id)
    if user is None:
        return False
    if deletion is None:
        if await open_account_deletion(session, user_id) is not None:
            # Requested while this waited for the account; the next run looks again.
            await session.commit()
            return False
        deletion = AccountDeletion(
            user_id=user_id,
            origin=AccountDeletionOrigin.OPERATOR,
            requested_by_user_id=user_id,
            reason=REAPPLIED_REASON,
            delete_authored_content=delete_authored_content,
            requested_at=now,
            scheduled_for=now,
        )
    elif deletion.status == AccountDeletionStatus.ERASING or _already_rescheduled(deletion, now):
        # Recorded before its last step by design: this one is still on its way, not back.
        await session.commit()
        return False
    # The grace period ended long ago, so signing in must not bring the account back.
    deletion.was_active = False
    deletion.scheduled_for = min(deletion.scheduled_for, now)
    await _commit_locked_request(session, user, deletion)
    return True


def _already_rescheduled(deletion: AccountDeletion, now: datetime) -> bool:
    """A held one waits for its release, however many runs pass."""
    return not deletion.was_active and deletion.scheduled_for <= now


async def _recreate_lost_requests(
    session: AsyncSession, storage: ObjectStorage, ledger: Ledger
) -> int:
    candidates = ledger.open_requests - ledger.cancelled_requests
    known: set[UUID] = set()
    for ids in batched(candidates, _LOOKUP_BATCH, strict=False):
        rows = await session.execute(select(AccountDeletion.id).where(AccountDeletion.id.in_(ids)))
        known.update(rows.scalars())
    await session.commit()
    recreated = 0
    for deletion_id in candidates - known:
        lost = await read_request(storage, deletion_id)
        if lost is None:
            continue
        if lost.user_id in ledger.erased_accounts:
            await forget_request(storage, deletion_id)
            continue
        recreated += await _recreate(session, lost)
    return recreated


async def _recreate(session: AsyncSession, lost: LostRequest) -> bool:
    user = await _lock_intact_account(session, lost.user_id)
    if user is None:
        return False
    if await open_account_deletion(session, lost.user_id) is not None:
        # Asked again since the restore; the newer request stands.
        await session.commit()
        return False
    # An operator created after the backup was taken is unknown to the restored database.
    requester = await session.get(User, lost.requested_by_user_id)
    await _commit_locked_request(
        session,
        user,
        AccountDeletion(
            id=lost.deletion_id,
            user_id=lost.user_id,
            origin=lost.origin,
            requested_by_user_id=requester.id if requester is not None else lost.user_id,
            reason=RECREATED_REASON,
            was_active=user.is_active,
            delete_authored_content=lost.delete_authored_content,
            requested_at=lost.requested_at,
            scheduled_for=max(lost.scheduled_for, datetime.now(UTC)),
        ),
    )
    return True


async def _repeat_holds(session: AsyncSession, ledger: Ledger) -> int:
    """A hold the database never heard of was lost with a restore. One it has a record of and no
    longer applies was released, whatever the ledger still says.
    """
    lost: list[UUID] = []
    for ids in batched(ledger.held_requests, _LOOKUP_BATCH, strict=False):
        placed = (
            select(AuditEvent.id)
            .where(
                AuditEvent.resource_type == AuditResourceType.USER,
                AuditEvent.resource_id == AccountDeletion.user_id,
                AuditEvent.action == Action.USER_DELETION_HELD,
                AuditEvent.details["deletion_id"].astext == cast(AccountDeletion.id, String),
            )
            .exists()
        )
        rows = await session.execute(
            select(AccountDeletion.user_id).where(
                AccountDeletion.id.in_(ids),
                AccountDeletion.status == AccountDeletionStatus.PENDING,
                AccountDeletion.held_at.is_(None),
                ~placed,
            )
        )
        lost.extend(rows.scalars())
    await session.commit()
    repeated = 0
    for user_id in lost:
        deletion = await lock_open_account_deletion(session, user_id)
        if (
            deletion is not None
            and deletion.status == AccountDeletionStatus.PENDING
            and deletion.held_at is None
            and deletion.id in ledger.held_requests
        ):
            deletion.held_at = datetime.now(UTC)
            deletion.hold_reason = REHELD_REASON
            session.add(deletion)
            await stage_hold_event(
                session,
                deletion,
                action=Action.USER_DELETION_HELD,
                actor_user_id=None,
                reason=REHELD_REASON,
                carried_over=True,
            )
            repeated += 1
        await session.commit()
    return repeated


async def _commit_locked_request(
    session: AsyncSession, user: User, deletion: AccountDeletion
) -> None:
    session.add(deletion)
    user.is_active = False
    revoked = await stage_revoke_all_access(session, user)
    await write_audit_event(
        session,
        organization_id=None,
        actor_user_id=None,
        action=Action.USER_DELETION_REQUESTED,
        resource_type=AuditResourceType.USER,
        resource_id=user.id,
        details={"deletion_id": str(deletion.id), "reapplied_after_restore": True},
    )
    await session.commit()
    await finish_revoke_all_access_after_commit(revoked)


async def _intact_accounts(session: AsyncSession, user_ids: Iterable[UUID]) -> list[UUID]:
    intact: list[UUID] = []
    for ids in batched(user_ids, _LOOKUP_BATCH, strict=False):
        rows = await session.execute(
            select(User.id).where(User.id.in_(ids), User.erased_at.is_(None))
        )
        intact.extend(rows.scalars())
    await session.commit()
    return intact


async def _lock_intact_account(session: AsyncSession, user_id: UUID) -> User | None:
    """A request locks the account before it looks for an open deletion, so this does as well."""
    user = (
        await session.execute(
            select(User)
            .where(User.id == user_id, User.erased_at.is_(None))
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if user is None:
        await session.commit()
    return user


async def _record_current_state(
    session: AsyncSession, storage: ObjectStorage, ledger: Ledger
) -> None:
    """Also fills a ledger that lost entries, so a replaced store does not stay forgetful."""
    is_open = AccountDeletion.status.in_(OPEN_DELETION_STATUSES)
    open_requests = (await session.execute(select(AccountDeletion).where(is_open))).scalars().all()
    settled = (
        await session.execute(
            select(
                AccountDeletion.id,
                AccountDeletion.user_id,
                AccountDeletion.status,
                AccountDeletion.delete_authored_content,
                AccountDeletion.cancelled_at,
                AccountDeletion.completed_at,
            ).where(~is_open)
        )
    ).all()
    await session.commit()
    for deletion in open_requests:
        if deletion.id not in ledger.open_requests:
            await record_request(storage, deletion)
        if deletion.held_at is not None and deletion.id not in ledger.held_requests:
            await record_hold(storage, deletion.id, held_at=deletion.held_at)
    held_ids = {deletion.id for deletion in open_requests if deletion.held_at is not None}
    for deletion in settled:
        if deletion.status == AccountDeletionStatus.COMPLETED:
            if deletion.user_id not in ledger.erased_accounts:
                await record_erasure(
                    storage,
                    deletion.user_id,
                    delete_authored_content=deletion.delete_authored_content,
                    erased_at=deletion.completed_at,
                )
        elif deletion.id not in ledger.cancelled_requests:
            await record_cancellation(storage, deletion.id, cancelled_at=deletion.cancelled_at)
    # Only once the outcome is on record: until then the open entry is all there is.
    settled_ids = {deletion.id for deletion in settled} | ledger.cancelled_requests
    for deletion_id in ledger.open_requests & settled_ids:
        await forget_request(storage, deletion_id)
    known_ids = {deletion.id for deletion in open_requests} | settled_ids
    for deletion_id in (ledger.held_requests & known_ids) - held_ids:
        await forget_hold(storage, deletion_id)
