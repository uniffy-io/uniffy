"""What an operator sees of an account's scheduled erasure."""

from collections.abc import Collection
from datetime import UTC, datetime, timedelta
from typing import NamedTuple
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.login.account_deletion import (
    OPEN_DELETION_STATUSES,
    AccountDeletion,
    AccountDeletionStatus,
)

# The erasure runs every hour and retries by itself, so a day late means it needs a person.
OVERDUE_AFTER = timedelta(days=1)


class PlatformUserDeletion(NamedTuple):
    scheduled_for: datetime
    erasing: bool
    started_at: datetime | None
    attempts: int
    last_failure: str | None
    overdue: bool
    held_at: datetime | None
    hold_reason: str | None


async def fetch_open_deletions(
    session: AsyncSession, user_ids: Collection[UUID]
) -> dict[UUID, PlatformUserDeletion]:
    if not user_ids:
        return {}
    deletions = await session.scalars(
        select(AccountDeletion)
        .where(
            AccountDeletion.user_id.in_(user_ids),
            AccountDeletion.status.in_(OPEN_DELETION_STATUSES),
        )
        .execution_options(populate_existing=True)
    )
    overdue_before = datetime.now(UTC) - OVERDUE_AFTER
    return {
        deletion.user_id: PlatformUserDeletion(
            scheduled_for=deletion.scheduled_for,
            erasing=deletion.status == AccountDeletionStatus.ERASING,
            started_at=deletion.started_at,
            attempts=deletion.attempts,
            last_failure=deletion.last_error,
            overdue=deletion.held_at is None and deletion.scheduled_for < overdue_before,
            held_at=deletion.held_at,
            hold_reason=deletion.hold_reason,
        )
        for deletion in deletions
    }
