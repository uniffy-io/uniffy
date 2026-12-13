"""The core worker sweep that brings every organization on a plan in line with its new terms."""

import time
from datetime import UTC, datetime
from enum import StrEnum
from typing import Any
from uuid import UUID

from loguru import logger
from sqlalchemy import ColumnElement, Row, and_, not_, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.jobs import JobEnqueueOutcome, enqueue_job_reconnecting
from uniffy.core.models.billing import BillingAccount, BillingPlan, BillingPlanTerms
from uniffy.core.models.login.organization import Organization
from uniffy.domains.billing.accounts import lock_billing_account
from uniffy.domains.billing.config import load_billing_config
from uniffy.domains.billing.entitlements import (
    PLAN_HOLDING_STATUSES,
    caps_in_line,
    resolve_entitlement,
    stage_billing_caps,
)
from uniffy.domains.billing.jobs.contracts import (
    BILLING_REAPPLY_CAPS_TIMEOUT_SECONDS,
    REAPPLY_CAPS,
    ReapplyCapsArgs,
    reapply_job_id,
)
from uniffy.domains.billing.pins import fill_missing_pins
from uniffy.domains.billing.terms import TermsBook, load_account_terms, load_pinned_terms_book
from uniffy.infrastructure.database import open_session

logger = logger.bind(component="billing.jobs.reapply")

REAPPLY_BATCH = 500
# A run hands the rest of the walk to a fresh job well inside its deadline.
REAPPLY_RUN_SECONDS = BILLING_REAPPLY_CAPS_TIMEOUT_SECONDS // 2


class SweepStatus(StrEnum):
    DISABLED = "disabled"
    DONE = "done"
    CONTINUED = "continued"
    # The rest was not handed on; the reconcile schedule restarts it.
    INTERRUPTED = "interrupted"
    # Walked to the end with an organization failed on the way; the version stays unswept.
    INCOMPLETE = "incomplete"


async def queue_caps_reapply(
    plan: BillingPlan, terms_id: UUID, *, after: UUID | None = None
) -> bool:
    """Runs after the terms commit; the reconcile schedule queues a sweep that never ran."""
    args = ReapplyCapsArgs(
        plan=plan.value, terms_id=str(terms_id), after=str(after) if after else None
    )
    try:
        result = await enqueue_job_reconnecting(
            REAPPLY_CAPS, _job_id=reapply_job_id(terms_id, after), **args
        )
    except Exception as exc:
        logger.warning("Caps sweep not queued", plan=plan.value, error_type=type(exc).__name__)
        return False
    if result.outcome == JobEnqueueOutcome.UNAVAILABLE:
        logger.warning("Caps sweep not queued", plan=plan.value, reason=result.outcome.value)
    return result.outcome == JobEnqueueOutcome.ENQUEUED


async def reapply_caps(
    ctx: dict[str, Any], plan: str, terms_id: str, after: str | None = None
) -> dict[str, int | str]:
    """Walks every organization whose caps read the plan's terms, one transaction each. A
    missing pin is filled with the current version, and caps billing wrote before are rewritten
    only where they drifted, so a raise reaches everyone and a cut nobody pinned to older terms.

    The stored cursor moves only past organizations that all succeeded, so one failure keeps
    the version unswept, and the restart that reconcile queues resumes just before it.
    """
    if load_billing_config() is None:
        return {"status": SweepStatus.DISABLED.value}
    target = BillingPlan(plan)
    version = UUID(terms_id)
    cursor = UUID(after) if after else None
    started = time.monotonic()
    walked = rewritten = failed = 0
    in_line = True
    await _beat(version)
    while True:
        async with open_session() as session:
            batch = await _batch(session, target, cursor, datetime.now(UTC))
            book = await load_pinned_terms_book(session, _pins(batch))
        for row in batch:
            outcome = await _reapply_one(row.organization_id, book)
            walked += 1
            rewritten += outcome is True
            failed += outcome is None
        in_line = in_line and failed == 0
        if len(batch) < REAPPLY_BATCH:
            break
        reached = batch[-1].organization_id
        in_line = await _record_progress(version, cursor, reached, advance=in_line)
        cursor = reached
        if time.monotonic() - started > REAPPLY_RUN_SECONDS:
            if await queue_caps_reapply(target, version, after=cursor):
                return _result(SweepStatus.CONTINUED, walked, rewritten, failed)
            # Not handed on: the reconcile schedule restarts it once the heartbeat goes stale.
            return _result(SweepStatus.INTERRUPTED, walked, rewritten, failed)
    if in_line and await _mark_swept(version, cursor):
        status = SweepStatus.DONE
    else:
        status = SweepStatus.INCOMPLETE
        await _beat(version)
    if rewritten or failed or status is not SweepStatus.DONE:
        logger.info(
            "Caps sweep finished",
            plan=plan,
            status=status,
            walked=walked,
            rewritten=rewritten,
            failed=failed,
        )
    return _result(status, walked, rewritten, failed)


async def _batch(
    session: AsyncSession, plan: BillingPlan, after: UUID | None, now: datetime
) -> list[Row[Any]]:
    """The next organizations with the pins they hold, so one terms query serves the batch."""
    query = (
        select(BillingAccount.organization_id, BillingAccount.terms_id, BillingAccount.comp_terms_id)
        .join(Organization, Organization.id == BillingAccount.organization_id)
        .where(Organization.deleted_at.is_(None))
    )
    if plan is BillingPlan.FREE:
        query = query.where(_reads_free_terms(now))
    else:
        query = query.where(or_(BillingAccount.plan == plan, BillingAccount.comp_plan == plan))
    if after is not None:
        query = query.where(BillingAccount.organization_id > after)
    rows = await session.execute(query.order_by(BillingAccount.organization_id).limit(REAPPLY_BATCH))
    return list(rows)


def _reads_free_terms(now: datetime) -> ColumnElement[bool]:
    """Free terms reach every organization without a paid plan or a comp in force. Those with
    one read them only as a floor, which their plan clears unless a special seat range lets
    them buy below its minimum.
    """
    paid = and_(
        BillingAccount.plan != BillingPlan.FREE,
        BillingAccount.status.in_(PLAN_HOLDING_STATUSES),
    )
    comp = and_(
        BillingAccount.comp_plan.is_not(None),
        or_(BillingAccount.comp_until.is_(None), BillingAccount.comp_until > now),
    )
    return or_(not_(or_(paid, comp)), BillingAccount.special_min_seats.is_not(None))


def _pins(batch: list[Row[Any]]) -> set[UUID]:
    return {pin for row in batch for pin in (row.terms_id, row.comp_terms_id) if pin is not None}


async def _reapply_one(organization_id: UUID, book: TermsBook | None = None) -> bool | None:
    """True when the caps were rewritten, None when the organization failed; one failure is
    logged and leaves the rest of the sweep to run.
    """
    try:
        async with open_session() as session:
            account = await lock_billing_account(session, organization_id)
            # An organization billing never wrote caps for is left to the audited backfill.
            if account is None or not _caps_applied_before(account):
                await session.rollback()
                return False
            if book is None or not book.holds(account):
                # Its pins moved since the batch was read.
                book = await load_account_terms(session, account)
            fill_missing_pins(book, account)
            entitlement = resolve_entitlement(book, account, datetime.now(UTC))
            rewrite = not await caps_in_line(session, account, entitlement)
            if rewrite:
                await stage_billing_caps(session, account, entitlement)
            await session.commit()
    except Exception as exc:
        logger.error(
            "Caps reapply failed",
            organization_id=str(organization_id),
            error_type=type(exc).__name__,
        )
        return None
    return rewrite


def _caps_applied_before(account: BillingAccount) -> bool:
    return account.applied_max_members is not None or account.applied_storage_quota_bytes is not None


async def _record_progress(
    terms_id: UUID, expected: UUID | None, reached: UUID, *, advance: bool
) -> bool:
    """Beats, and moves the stored cursor to `reached` while it still stands at `expected`;
    True when it moved. A cursor elsewhere means a failure before this run, or another run.
    """
    async with open_session() as session:
        moved = False
        if advance:
            moved = (
                await session.execute(
                    update(BillingPlanTerms)
                    .where(
                        BillingPlanTerms.id == terms_id,
                        BillingPlanTerms.caps_sweep_cursor.is_not_distinct_from(expected),
                    )
                    .values(caps_sweep_cursor=reached, caps_sweep_heartbeat_at=datetime.now(UTC))
                    .returning(BillingPlanTerms.id)
                    .execution_options(synchronize_session=False)
                )
            ).first() is not None
        if not moved:
            await _stage_beat(session, terms_id)
        await session.commit()
    return moved


async def _mark_swept(terms_id: UUID, expected: UUID | None) -> bool:
    """Only a walk that started where the clean cursor stands may finish the version."""
    async with open_session() as session:
        now = datetime.now(UTC)
        swept = (
            await session.execute(
                update(BillingPlanTerms)
                .where(
                    BillingPlanTerms.id == terms_id,
                    BillingPlanTerms.caps_reapplied_at.is_(None),
                    BillingPlanTerms.caps_sweep_cursor.is_not_distinct_from(expected),
                )
                .values(caps_reapplied_at=now, caps_sweep_cursor=None, caps_sweep_heartbeat_at=now)
                .returning(BillingPlanTerms.id)
                .execution_options(synchronize_session=False)
            )
        ).first() is not None
        await session.commit()
    return swept


async def _beat(terms_id: UUID) -> None:
    async with open_session() as session:
        await _stage_beat(session, terms_id)
        await session.commit()


async def _stage_beat(session: AsyncSession, terms_id: UUID) -> None:
    await session.execute(
        update(BillingPlanTerms)
        .where(BillingPlanTerms.id == terms_id)
        .values(caps_sweep_heartbeat_at=datetime.now(UTC))
        .execution_options(synchronize_session=False)
    )


def _result(status: SweepStatus, walked: int, rewritten: int, failed: int) -> dict[str, int | str]:
    return {"status": status.value, "walked": walked, "rewritten": rewritten, "failed": failed}
