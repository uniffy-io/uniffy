"""Legal holds: keeping a scheduled erasure from starting until an operator releases it."""

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.audit.actions import Action
from uniffy.core.errors import NotFoundError
from uniffy.core.models.login.account_deletion import AccountDeletion, AccountDeletionStatus
from uniffy.core.users.deletion import clear_hold, lock_open_account_deletion
from uniffy.domains.users.deletion.effects import commit_and_finish
from uniffy.domains.users.deletion.errors import AccountErasureStartedError
from uniffy.domains.users.deletion.operations import prompt_erasure_if_due, prompt_ledger
from uniffy.domains.users.deletion.trail import stage_hold_event


async def hold_account_deletion(
    session: AsyncSession, user_id: UUID, *, operator_user_id: UUID, reason: str
) -> None:
    """A second hold changes nothing, so the first reason stands.

    The owner may still restore the account until its date: that keeps the data as well, and the
    hold comes back with their next request.
    """
    deletion = await _lock_pending(session, user_id)
    if deletion.held_at is not None:
        return
    deletion.held_at = datetime.now(UTC)
    deletion.held_by_user_id = operator_user_id
    deletion.hold_reason = reason
    session.add(deletion)
    await stage_hold_event(
        session,
        deletion,
        action=Action.USER_DELETION_HELD,
        actor_user_id=operator_user_id,
        reason=reason,
    )
    await commit_and_finish(session, prompt_ledger)


async def release_account_deletion(
    session: AsyncSession, user_id: UUID, *, operator_user_id: UUID, reason: str
) -> None:
    deletion = await _lock_pending(session, user_id)
    if deletion.held_at is None:
        return
    clear_hold(deletion)
    session.add(deletion)
    await stage_hold_event(
        session,
        deletion,
        action=Action.USER_DELETION_RELEASED,
        actor_user_id=operator_user_id,
        reason=reason,
    )
    await commit_and_finish(session, lambda: prompt_erasure_if_due(deletion))


async def _lock_pending(session: AsyncSession, user_id: UUID) -> AccountDeletion:
    deletion = await lock_open_account_deletion(session, user_id)
    if deletion is None:
        raise NotFoundError("Account deletion", str(user_id))
    if deletion.status != AccountDeletionStatus.PENDING:
        raise AccountErasureStartedError
    return deletion
