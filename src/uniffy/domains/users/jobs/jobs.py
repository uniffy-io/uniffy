"""Erase accounts whose grace period has ended, and remind the ones about to be."""

import asyncio
import time
from datetime import UTC, datetime, timedelta
from typing import Any, cast
from uuid import UUID

from loguru import logger
from sqlalchemy import select, update

from uniffy.core.jobs.locks import acquire_owned_job_lock, release_owned_job_lock
from uniffy.core.models.login.account_deletion import (
    OPEN_DELETION_STATUSES,
    AccountDeletion,
    AccountDeletionStatus,
)
from uniffy.core.models.login.organization_member import OrganizationMember
from uniffy.core.models.login.user import User
from uniffy.core.realtime.buffer import UPDATE_BUFFER_CTX_KEY, UpdateBuffer
from uniffy.core.search import SEARCH_INDEXER_CTX_KEY
from uniffy.core.storage import OBJECT_STORAGE_CTX_KEY, ObjectStorage
from uniffy.domains.calls.lifecycle import CALL_LIFECYCLE_CTX_KEY
from uniffy.domains.users.deletion.mail import (
    REMINDER_TEMPLATE,
    enqueue_account_mail,
    format_mail_date,
)
from uniffy.domains.users.erasure.ledger import reschedule_resurrected_accounts
from uniffy.domains.users.erasure.pipeline import AccountErasure
from uniffy.infrastructure.database.session import open_session
from uniffy.infrastructure.valkey.ops import get_ops_client

logger = logger.bind(component="users.jobs.jobs")

PROCESS_ACCOUNT_DELETIONS_JOB_TIMEOUT_SECONDS = 1800
_LOCK_KEY = "account_deletions:lock"
_LOCK_TTL_SECONDS = PROCESS_ACCOUNT_DELETIONS_JOB_TIMEOUT_SECONDS + 30
_BATCH_SIZE = 25
# One account may not use up the run: the others wait behind it, and it resumes next time.
_ERASURE_BUDGET_SECONDS = 600
# Time a run that outlasted its budget still needs to write down why it stopped.
_FAILURE_RECORD_SLACK_SECONDS = 60
_MAX_ERASURES_PER_RUN = 1000
# Accounts erased side by side, each through its own database session.
_ERASURE_LANES = 3
_MAX_REMINDER_BATCHES = 40
REMINDER_LEAD = timedelta(days=3)


async def process_account_deletions(ctx: dict[str, Any]) -> dict[str, Any]:
    """One failed erasure stays in ERASING for the next run and does not hold back the others."""
    client = get_ops_client()
    if client is None:
        return {"status": "skipped", "reason": "lock_unavailable"}
    lock_token = await acquire_owned_job_lock(client, _LOCK_KEY, _LOCK_TTL_SECONDS)
    if lock_token is None:
        return {"status": "skipped", "reason": "lock_held"}
    try:
        started = time.monotonic()
        reminded = await _send_reminders()
        reapplied = await _reapply_after_restore(ctx)
        erased, failed = await _erase_due(ctx, started)
        return {
            "status": "success",
            "erased": erased,
            "failed": failed,
            "reminded": reminded,
            "reapplied": reapplied,
        }
    finally:
        await release_owned_job_lock(client, _LOCK_KEY, lock_token)


async def _reapply_after_restore(ctx: dict[str, Any]) -> int:
    """An unreadable ledger must not stop the accounts that are due today."""
    try:
        async with open_session() as session:
            return await reschedule_resurrected_accounts(
                session, cast(ObjectStorage, ctx[OBJECT_STORAGE_CTX_KEY])
            )
    except Exception:
        logger.opt(exception=True).error("erasure ledger reconciliation failed")
        return 0


async def _due_batch(attempted: set[UUID]) -> list[UUID]:
    """Accounts that failed before come after the ones never tried, so they cannot starve them."""
    async with open_session() as session:
        return list(
            (
                await session.execute(
                    select(AccountDeletion.id)
                    .where(
                        AccountDeletion.status.in_(OPEN_DELETION_STATUSES),
                        AccountDeletion.scheduled_for <= datetime.now(UTC),
                        AccountDeletion.id.not_in(attempted),
                    )
                    .order_by(AccountDeletion.attempts, AccountDeletion.scheduled_for)
                    .limit(_BATCH_SIZE)
                )
            )
            .scalars()
            .all()
        )


async def _organizations_of(deletion_id: UUID) -> set[UUID]:
    async with open_session() as session:
        return set(
            (
                await session.execute(
                    select(OrganizationMember.organization_id)
                    .join(AccountDeletion, AccountDeletion.user_id == OrganizationMember.user_id)
                    .where(AccountDeletion.id == deletion_id)
                )
            )
            .scalars()
            .all()
        )


class _ErasureLanes:
    """Erases due accounts side by side, never two that share an organization.

    Two people erased at once in one organization would each count the other as staying, and
    the organization they were the last two members of would never be purged.
    """

    def __init__(self, ctx: dict[str, Any], deadline: float) -> None:
        self._ctx = ctx
        self._deadline = deadline
        self._attempted: set[UUID] = set()
        self._running: dict[asyncio.Task[bool], tuple[UUID, set[UUID]]] = {}
        self.erased = 0
        self.failed = 0

    async def run(self) -> tuple[int, int]:
        try:
            while len(self._attempted) < _MAX_ERASURES_PER_RUN:
                due_ids = (
                    await _due_batch(self._attempted) if time.monotonic() < self._deadline else []
                )
                if not due_ids and not self._running:
                    break
                await self._start(due_ids)
                if not self._running:
                    break
                await self._settle(asyncio.FIRST_COMPLETED)
        except asyncio.CancelledError:
            # The job lock goes with this run, so no erasure may outlive it.
            for task in self._running:
                task.cancel()
            raise
        finally:
            if self._running:
                await self._settle(asyncio.ALL_COMPLETED)
        return self.erased, self.failed

    async def _start(self, due_ids: list[UUID]) -> None:
        busy = set().union(*(organizations for _, organizations in self._running.values()))
        for deletion_id in due_ids:
            if len(self._running) >= _ERASURE_LANES or time.monotonic() >= self._deadline:
                return
            organizations = await _organizations_of(deletion_id)
            if organizations & busy:
                continue
            self._attempted.add(deletion_id)
            busy |= organizations
            task = asyncio.create_task(_erase_one(self._ctx, deletion_id))
            self._running[task] = (deletion_id, organizations)

    async def _settle(self, return_when: str) -> None:
        done, _ = await asyncio.wait(self._running, return_when=return_when)
        for task in done:
            deletion_id, _ = self._running.pop(task)
            if task.cancelled():
                continue
            try:
                if task.result():
                    self.erased += 1
            except Exception:
                self.failed += 1
                logger.opt(exception=True).warning(
                    "account erasure left for the next run", deletion_id=str(deletion_id)
                )


async def _erase_due(ctx: dict[str, Any], started: float) -> tuple[int, int]:
    # An erasure that starts must be able to use its whole budget before the job times out.
    deadline = (
        started
        + PROCESS_ACCOUNT_DELETIONS_JOB_TIMEOUT_SECONDS
        - _ERASURE_BUDGET_SECONDS
        - _FAILURE_RECORD_SLACK_SECONDS
    )
    return await _ErasureLanes(ctx, deadline).run()


async def _erase_one(ctx: dict[str, Any], deletion_id: UUID) -> bool:
    async with open_session() as session:
        return await AccountErasure(
            session,
            storage=cast(ObjectStorage, ctx[OBJECT_STORAGE_CTX_KEY]),
            search_indexer=ctx[SEARCH_INDEXER_CTX_KEY],
            call_lifecycle=ctx[CALL_LIFECYCLE_CTX_KEY],
            buffer=cast(UpdateBuffer, ctx[UPDATE_BUFFER_CTX_KEY]),
        ).run(deletion_id, budget_seconds=_ERASURE_BUDGET_SECONDS)


async def _send_reminders() -> int:
    sent = 0
    for _ in range(_MAX_REMINDER_BATCHES):
        claimed, queued = await _send_reminder_batch()
        sent += queued
        # A queue that refused one mail refuses the rest; the next run tries them again.
        if claimed < _BATCH_SIZE or queued < claimed:
            break
    return sent


async def _send_reminder_batch() -> tuple[int, int]:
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
