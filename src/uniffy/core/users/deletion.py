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


async def lock_open_account_deletion(session: AsyncSession, user_id: UUID) -> AccountDeletion | None:
    """The erasure claims the request under this same row lock, so whoever holds it decides."""
    return (
        await session.execute(
            select(AccountDeletion)
            .where(
                AccountDeletion.user_id == user_id,
                AccountDeletion.status.in_(OPEN_DELETION_STATUSES),
            )
            .with_for_update()
            .execution_options(populate_existing=True)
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


async def unreleased_hold(session: AsyncSession, user_id: UUID) -> AccountDeletion | None:
    """The person's last request when it ended under a hold nobody released. Restoring the account
    keeps the data, so the hold only matters again once they ask for the next deletion.
    """
    last = (
        await session.execute(
            select(AccountDeletion)
            .where(AccountDeletion.user_id == user_id)
            .order_by(AccountDeletion.requested_at.desc(), AccountDeletion.id.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    return last if last is not None and last.held_at is not None else None


def clear_hold(deletion: AccountDeletion) -> None:
    deletion.held_at = None
    deletion.held_by_user_id = None
    deletion.hold_reason = None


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
