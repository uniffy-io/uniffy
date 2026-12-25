"""The last mail to an erased account, sent after its address has left the database."""

from datetime import UTC, datetime, timedelta
from uuid import UUID

from loguru import logger
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.crypto import CryptoError, DeploymentCipher
from uniffy.core.models.login.account_deletion import AccountDeletion, AccountDeletionStatus
from uniffy.domains.users.deletion.mail import DELETED_TEMPLATE, enqueue_account_mail
from uniffy.domains.users.erasure.failures import failure_fields
from uniffy.domains.users.erasure.tombstone import lock_account, scrub_identity

logger = logger.bind(component="users.erasure.completion")

IDENTITY_STEP = "identity"
# A mail that could not be queued in this time is not worth keeping the address for.
_ADDRESS_RETENTION = timedelta(days=7)
_BATCH_SIZE = 100


async def stage_identity_removal(session: AsyncSession, deletion_id: UUID, user_id: UUID) -> None:
    """The address leaves the account and a sealed copy enters the request in one commit, so the
    person is told about the erasure even when the worker stops right after it.
    """
    cipher = DeploymentCipher(session)
    try:
        # Creating the first key commits, so it happens before the account row is locked.
        await cipher.provision_if_missing()
        user = await lock_account(session, user_id)
        sealed = await cipher.encrypt(user.email)
    except CryptoError as exc:
        # The erasure matters more than the mail about it.
        logger.error(
            "account erasure continues without a completion mail",
            deletion_id=str(deletion_id),
            **failure_fields(exc),
        )
        user = await lock_account(session, user_id)
        sealed = None
    scrub_identity(user)
    session.add(user)
    await session.execute(
        update(AccountDeletion)
        .where(AccountDeletion.id == deletion_id)
        .values(completion_address_encrypted=sealed)
        .execution_options(synchronize_session=False)
    )


async def send_completion_mail(session: AsyncSession, deletion_id: UUID) -> bool:
    """True once the queue has the mail; the sealed address goes in the same breath."""
    deletion = (
        await session.execute(
            select(AccountDeletion)
            .where(
                AccountDeletion.id == deletion_id,
                AccountDeletion.status == AccountDeletionStatus.COMPLETED,
                AccountDeletion.completion_address_encrypted.is_not(None),
            )
            .with_for_update(skip_locked=True)
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if deletion is None or deletion.completion_address_encrypted is None:
        await session.commit()
        return False
    try:
        address = await DeploymentCipher(session).decrypt(deletion.completion_address_encrypted)
    except CryptoError as exc:
        logger.error(
            "completion mail given up, its address cannot be read",
            deletion_id=str(deletion_id),
            **failure_fields(exc),
        )
        deletion.completion_address_encrypted = None
        await session.commit()
        return False
    queued = await enqueue_account_mail(
        email=address,
        template=DELETED_TEMPLATE,
        context={},
        deletion_id=deletion.id,
        user_id=deletion.user_id,
    )
    if queued:
        deletion.completion_address_encrypted = None
        session.add(deletion)
    await session.commit()
    return queued


async def settle_completion_addresses(session: AsyncSession) -> int:
    """Send what an earlier run could not queue, and forget what has waited too long."""
    waiting = (
        await session.execute(
            select(
                AccountDeletion.id,
                AccountDeletion.status,
                AccountDeletion.completed_at,
                AccountDeletion.progress,
            )
            .where(AccountDeletion.completion_address_encrypted.is_not(None))
            .order_by(AccountDeletion.id)
            .limit(_BATCH_SIZE)
        )
    ).all()
    await session.commit()
    sent = 0
    expired: list[UUID] = []
    for deletion_id, status, completed_at, progress in waiting:
        if _sealed_at(completed_at, progress) <= datetime.now(UTC) - _ADDRESS_RETENTION:
            expired.append(deletion_id)
        elif status == AccountDeletionStatus.COMPLETED:
            sent += await send_completion_mail(session, deletion_id)
    if expired:
        await session.execute(
            update(AccountDeletion)
            .where(AccountDeletion.id.in_(expired))
            .values(completion_address_encrypted=None)
            .execution_options(synchronize_session=False)
        )
        await session.commit()
        logger.warning("completion mails given up after waiting too long", count=len(expired))
    return sent


def _sealed_at(completed_at: datetime | None, progress: dict[str, str]) -> datetime:
    """A finished request forgets its steps, so its completion stands in for the sealing."""
    if completed_at is not None:
        return completed_at
    return datetime.fromisoformat(progress[IDENTITY_STEP])
