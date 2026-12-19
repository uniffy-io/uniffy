"""Read the scheduled-deletion state of an account without reaching into a domain."""

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.login.account_deletion import (
    OPEN_DELETION_STATUSES,
    AccountDeletion,
    AccountDeletionStatus,
)


async def pending_account_deletion(session: AsyncSession, user_id: UUID) -> AccountDeletion | None:
    return (
        await session.execute(
            select(AccountDeletion).where(
                AccountDeletion.user_id == user_id,
                AccountDeletion.status == AccountDeletionStatus.PENDING,
            )
        )
    ).scalar_one_or_none()


async def open_account_deletion(session: AsyncSession, user_id: UUID) -> AccountDeletion | None:
    """Scheduled or already being erased: either way the account must stay locked."""
    return (
        await session.execute(
            select(AccountDeletion).where(
                AccountDeletion.user_id == user_id,
                AccountDeletion.status.in_(OPEN_DELETION_STATUSES),
            )
        )
    ).scalar_one_or_none()


def restorable_by_owner(deletion: AccountDeletion | None) -> bool:
    """Signing in may undo a deletion of an account that was usable, until the date it was given.

    Past that date the erasure may start at any moment, and the person was told it would.
    """
    return (
        deletion is not None
        and deletion.status == AccountDeletionStatus.PENDING
        and deletion.was_active
        and deletion.scheduled_for > datetime.now(UTC)
    )


async def account_erasure_started(session: AsyncSession, user_id: UUID) -> bool:
    """From the moment an erasure claims an account, nothing new may record its address."""
    return (
        await session.execute(
            select(AccountDeletion.id)
            .where(
                AccountDeletion.user_id == user_id,
                AccountDeletion.status.in_((
                    AccountDeletionStatus.ERASING,
                    AccountDeletionStatus.COMPLETED,
                )),
            )
            .limit(1)
        )
    ).first() is not None
