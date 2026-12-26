"""Erase accounts whose grace period has ended, and remind the ones about to be."""

import asyncio
import time
from datetime import UTC, datetime
from enum import StrEnum
from typing import Any, cast
from uuid import UUID

from loguru import logger
from sqlalchemy import func, select

from uniffy.core.jobs.locks import acquire_owned_job_lock, release_owned_job_lock
from uniffy.core.models.login.account_deletion import (
    OPEN_DELETION_STATUSES,
    AccountDeletion,
    AccountDeletionStatus,
)
from uniffy.core.models.login.organization_member import OrganizationMember
from uniffy.core.realtime.buffer import UPDATE_BUFFER_CTX_KEY, UpdateBuffer
from uniffy.core.search import SEARCH_INDEXER_CTX_KEY
from uniffy.core.storage import OBJECT_STORAGE_CTX_KEY, ObjectStorage
from uniffy.domains.calls.lifecycle import CALL_LIFECYCLE_CTX_KEY
from uniffy.domains.users.erasure.completion import settle_completion_addresses
from uniffy.domains.users.erasure.failures import failure_fields
from uniffy.domains.users.erasure.metrics import ERASURES_OVERDUE, OLDEST_OVERDUE_ERASURE_AGE
from uniffy.domains.users.erasure.pipeline import AccountErasure
from uniffy.domains.users.erasure.restore import LedgerOutcome, reconcile_with_ledger
from uniffy.domains.users.jobs.reminders import send_reminders
from uniffy.infrastructure.database.session import open_maintenance_session, open_session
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


class RunStatus(StrEnum):
    SUCCESS = "success"
    # Something was left for the next run: a failed erasure, or a ledger that could not be read.
    INCOMPLETE = "incomplete"
    SKIPPED = "skipped"


async def process_account_deletions(ctx: dict[str, Any]) -> dict[str, Any]:
    """One failed erasure stays in ERASING for the next run and does not hold back the others."""
    client = get_ops_client()
    if client is None:
        return {"status": RunStatus.SKIPPED.value, "reason": "lock_unavailable"}
    lock_token = await acquire_owned_job_lock(client, _LOCK_KEY, _LOCK_TTL_SECONDS)
    if lock_token is None:
        return {"status": RunStatus.SKIPPED.value, "reason": "lock_held"}
    try:
        started = time.monotonic()
        # Before the reminders and the erasures: a restored backup may bring back requests that
        # were withdrawn since.
        ledger = await _reconcile(ctx)
        reminded = await send_reminders()
        erased, failed = await _erase_due(ctx, started, only_started=ledger is None)
        overdue = await _publish_overdue()
        async with open_session() as session:
            confirmed = await settle_completion_addresses(session)
        complete = failed == 0 and ledger is not None
        outcome = ledger or LedgerOutcome()
        return {
            "status": (RunStatus.SUCCESS if complete else RunStatus.INCOMPLETE).value,
            "erased": erased,
            "failed": failed,
            "overdue": overdue,
            "reminded": reminded,
            "confirmed": confirmed,
            "ledger_read": ledger is not None,
            "cancelled": outcome.cancelled,
            "reapplied": outcome.reapplied,
            "recreated": outcome.recreated,
            "held": outcome.held,
        }
    finally:
        await release_owned_job_lock(client, _LOCK_KEY, lock_token)


async def _reconcile(ctx: dict[str, Any]) -> LedgerOutcome | None:
    """None when the ledger gave no answer. No erasure may start then, because the person may have
    withdrawn the request; one that already started has nothing left to withdraw and goes on.
    """
    try:
        async with open_session() as session:
            return await reconcile_with_ledger(
                session,
                cast(ObjectStorage, ctx[OBJECT_STORAGE_CTX_KEY]),
                call_lifecycle=ctx[CALL_LIFECYCLE_CTX_KEY],
            )
    except Exception as exc:
        logger.error("account deletion ledger was not reconciled", **failure_fields(exc))
        return None


async def _due_batch(attempted: set[UUID], *, only_started: bool) -> list[UUID]:
    """Accounts that failed before come after the ones never tried, so they cannot starve them."""
    statuses = (AccountDeletionStatus.ERASING,) if only_started else OPEN_DELETION_STATUSES
    async with open_session() as session:
        return list(
            (
                await session.execute(
                    select(AccountDeletion.id)
                    .where(
                        AccountDeletion.status.in_(statuses),
                        AccountDeletion.held_at.is_(None),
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


async def _publish_overdue() -> int:
    """Read after the run, so what it could not finish is all that counts."""
    now = datetime.now(UTC)
    async with open_session() as session:
        overdue, oldest = (
            await session.execute(
                select(func.count(), func.min(AccountDeletion.scheduled_for)).where(
                    AccountDeletion.status.in_(OPEN_DELETION_STATUSES),
                    AccountDeletion.held_at.is_(None),
                    AccountDeletion.scheduled_for <= now,
                )
            )
        ).one()
    ERASURES_OVERDUE.set(overdue)
    OLDEST_OVERDUE_ERASURE_AGE.set((now - oldest).total_seconds() if oldest is not None else 0)
    return overdue


class _ErasureLanes:
    """Erases due accounts side by side, never two that share an organization.

    Two people erased at once in one organization would each count the other as staying, and
    the organization they were the last two members of would never be purged.
    """

    def __init__(self, ctx: dict[str, Any], deadline: float, *, only_started: bool = False) -> None:
        self._ctx = ctx
        self._deadline = deadline
        self._only_started = only_started
        self._attempted: set[UUID] = set()
        self._running: dict[asyncio.Task[bool], tuple[UUID, set[UUID]]] = {}
        self.erased = 0
        self.failed = 0

    async def run(self) -> tuple[int, int]:
        try:
            while len(self._attempted) < _MAX_ERASURES_PER_RUN:
                due_ids = (
                    await _due_batch(self._attempted, only_started=self._only_started)
                    if time.monotonic() < self._deadline
                    else []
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
            except Exception as exc:
                self.failed += 1
                logger.warning(
                    "account erasure left for the next run",
                    deletion_id=str(deletion_id),
                    error_type=type(exc).__name__,
                )


async def _erase_due(ctx: dict[str, Any], started: float, *, only_started: bool) -> tuple[int, int]:
    # An erasure that starts must be able to use its whole budget before the job times out.
    deadline = (
        started
        + PROCESS_ACCOUNT_DELETIONS_JOB_TIMEOUT_SECONDS
        - _ERASURE_BUDGET_SECONDS
        - _FAILURE_RECORD_SLACK_SECONDS
    )
    return await _ErasureLanes(ctx, deadline, only_started=only_started).run()


async def _erase_one(ctx: dict[str, Any], deletion_id: UUID) -> bool:
    async with open_maintenance_session() as session:
        return await AccountErasure(
            session,
            storage=cast(ObjectStorage, ctx[OBJECT_STORAGE_CTX_KEY]),
            search_indexer=ctx[SEARCH_INDEXER_CTX_KEY],
            call_lifecycle=ctx[CALL_LIFECYCLE_CTX_KEY],
            buffer=cast(UpdateBuffer, ctx[UPDATE_BUFFER_CTX_KEY]),
        ).run(deletion_id, budget_seconds=_ERASURE_BUDGET_SECONDS)
