"""Remind the owners of accounts that are about to be erased."""

from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy import select, update

from uniffy.core.models.login.account_deletion import AccountDeletion, AccountDeletionStatus
from uniffy.core.models.login.user import User
from uniffy.domains.users.deletion.mail import (
    REMINDER_TEMPLATE,
    enqueue_account_mail,
    format_mail_date,
)
from uniffy.infrastructure.database.session import open_session

REMINDER_LEAD = timedelta(days=3)
_BATCH_SIZE = 25
_MAX_BATCHES = 40


async def send_reminders() -> int:
    sent = 0
    for _ in range(_MAX_BATCHES):
        claimed, queued = await _send_batch()
        sent += queued
        # A queue that refused one mail refuses the rest; the next run tries them again.
        if claimed < _BATCH_SIZE or queued < claimed:
            break
    return sent


async def _send_batch() -> tuple[int, int]:
    """The reminder mark commits before the mail is queued, so a retry never sends it twice.

    A mail the queue refused gets its mark back, so the next run tries it again.
    """
    now = datetime.now(UTC)
    async with open_session() as session:
        rows = (
            await session.execute(
                select(AccountDeletion, User.email)
                .join(User, User.id == AccountDeletion.user_id)
                .where(
                    AccountDeletion.status == AccountDeletionStatus.PENDING,
                    # A held account is not erased on its date, so the mail would be wrong.
                    AccountDeletion.held_at.is_(None),
                    AccountDeletion.reminder_sent_at.is_(None),
                    AccountDeletion.was_active.is_(True),
                    AccountDeletion.scheduled_for > now,
                    AccountDeletion.scheduled_for <= now + REMINDER_LEAD,
                    # A request with a shorter grace period than the lead was confirmed moments ago.
                    AccountDeletion.requested_at < AccountDeletion.scheduled_for - REMINDER_LEAD,
                )
                .order_by(AccountDeletion.scheduled_for)
                .limit(_BATCH_SIZE)
                .with_for_update(of=AccountDeletion, skip_locked=True)
            )
        ).all()
        pending = [
            (deletion.id, deletion.user_id, email, deletion.scheduled_for)
            for deletion, email in rows
        ]
        for deletion, _ in rows:
            deletion.reminder_sent_at = now
            session.add(deletion)
        await session.commit()

        refused: list[UUID] = []
        for deletion_id, user_id, email, scheduled_for in pending:
            queued = await enqueue_account_mail(
                email=email,
                template=REMINDER_TEMPLATE,
                context={"scheduled_for": format_mail_date(scheduled_for)},
                deletion_id=deletion_id,
                user_id=user_id,
            )
            if not queued:
                refused.append(deletion_id)
        if refused:
            await session.execute(
                update(AccountDeletion)
                .where(
                    AccountDeletion.id.in_(refused),
                    AccountDeletion.reminder_sent_at == now,
                )
                .values(reminder_sent_at=None)
            )
            await session.commit()
    return len(pending), len(pending) - len(refused)
