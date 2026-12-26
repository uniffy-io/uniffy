"""Billing schedules on the egress fleet: the recovery sweep and the Stripe price sync."""

import asyncio
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

from loguru import logger
from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from uniffy.core.jobs import JobEnqueueOutcome, JobRef, enqueue_job_reconnecting
from uniffy.core.models.billing import BillingAccount, BillingEvent, BillingPlan, BillingPlanTerms
from uniffy.core.models.login.organization import Organization
from uniffy.domains.billing.accounts import lock_billing_account
from uniffy.domains.billing.catalog import BILLING_CATALOG
from uniffy.domains.billing.config import load_billing_config
from uniffy.domains.billing.contact import due_contacts, due_settlements
from uniffy.domains.billing.entitlements import ENDED_STATUSES
from uniffy.domains.billing.expiry import stage_comp_expiry, stage_special_terms_expiry
from uniffy.domains.billing.jobs.common import stripe_client
from uniffy.domains.billing.jobs.contracts import (
    APPLY_EVENT,
    BILLING_RECONCILE_TIMEOUT_SECONDS,
    BILLING_SYNC_PRICES_TIMEOUT_SECONDS,
    CANCEL_FOR_DELETED_ORG,
    SETTLE_CUSTOMER,
    SYNC_CONTACT,
    ApplyEventArgs,
    CancelForDeletedOrgArgs,
    SettleCustomerArgs,
    SyncContactArgs,
    apply_event_job_id,
    cancel_job_id,
    contact_job_id,
    settle_job_id,
)
from uniffy.domains.billing.jobs.reapply import queue_caps_reapply
from uniffy.domains.billing.metrics import BILLING_OLDEST_UNPROCESSED_EVENT_AGE
from uniffy.domains.billing.stripe import StripeError
from uniffy.domains.billing.stripe.objects import integer, text
from uniffy.domains.billing.stripe.prices import LICENSED
from uniffy.domains.billing.terms import load_terms_book, stage_terms_price_id
from uniffy.infrastructure.database import open_session

logger = logger.bind(component="billing.jobs.maintenance")

# The webhook queues an event as it lands; the sweep only picks up what that missed.
EVENT_RETRY_AFTER = timedelta(minutes=1)
# A live sweep beats after every batch; the schedule restarts one only once it went this quiet.
SWEEP_RETRY_AFTER = timedelta(minutes=10)
_BATCH = 100
_RECURRING = "recurring"


async def reconcile_billing(ctx: dict[str, Any]) -> dict[str, int | str]:
    """Retries due events, stops billing deleted organizations, ends lapsed comps and special
    terms, and restarts caps sweeps that never finished.
    """
    if load_billing_config() is None:
        return {"status": "disabled"}
    now = datetime.now(UTC)
    async with asyncio.timeout(BILLING_RECONCILE_TIMEOUT_SECONDS - 5):
        async with open_session() as session:
            oldest = await session.scalar(
                select(func.min(BillingEvent.received_at)).where(BillingEvent.processed_at.is_(None))
            )
            event_ids = await _due_events(session, now)
            deleted = await _deleted_still_billing(session, now)
            lapsed = await _lapsed_comps(session, now)
            lapsed_special = await _lapsed_special_terms(session, now)
            unswept = await _unswept_terms(session, now)
        BILLING_OLDEST_UNPROCESSED_EVENT_AGE.set(
            max(0.0, (now - oldest).total_seconds()) if oldest is not None else 0.0
        )
        queued_events = 0
        for event_id in event_ids:
            queued_events += await _enqueue(
                APPLY_EVENT,
                apply_event_job_id(event_id),
                ApplyEventArgs(billing_event_id=str(event_id)),
            )
        queued_cancels = 0
        for organization_id in deleted:
            queued_cancels += await _enqueue(
                CANCEL_FOR_DELETED_ORG,
                cancel_job_id(organization_id),
                CancelForDeletedOrgArgs(organization_id=str(organization_id)),
            )
        expired = 0
        for organization_id in lapsed:
            expired += await _expire(organization_id, now, stage_comp_expiry)
        expired_special = 0
        for organization_id in lapsed_special:
            expired_special += await _expire(organization_id, now, stage_special_terms_expiry)
        sweeps = 0
        for plan, terms_id, cursor in unswept:
            sweeps += await queue_caps_reapply(plan, terms_id, after=cursor)
        customers = await queue_due_customers(now)
    if queued_events or queued_cancels or expired or expired_special or sweeps or customers:
        logger.info(
            "Billing reconcile pass",
            events=queued_events,
            cancels=queued_cancels,
            expired_comps=expired,
            expired_special_terms=expired_special,
            caps_sweeps=sweeps,
            customers=customers,
        )
    return {
        "events": queued_events,
        "cancels": queued_cancels,
        "expired_comps": expired,
        "expired_special_terms": expired_special,
        "caps_sweeps": sweeps,
        "customers": customers,
    }


async def queue_due_customers(now: datetime) -> int:
    """Finds the Stripe customers whose address no longer is their owner's and the ones to end
    before a purge, also when the job that should have done it was lost.
    """
    async with open_session() as session:
        contacts = await due_contacts(session, now, limit=_BATCH)
        settlements = await due_settlements(session, now, limit=_BATCH)
    queued = 0
    for organization_id in contacts:
        queued += await _enqueue(
            SYNC_CONTACT,
            contact_job_id(organization_id),
            SyncContactArgs(organization_id=str(organization_id)),
        )
    for organization_id in settlements:
        queued += await _enqueue(
            SETTLE_CUSTOMER,
            settle_job_id(organization_id),
            SettleCustomerArgs(organization_id=str(organization_id)),
        )
    return queued


async def sync_billing_prices(ctx: dict[str, Any]) -> dict[str, int | str]:
    """Asks Stripe only while a paid plan's stored current version has no price yet, and then
    records the lookup key price when its amount is the version's.
    """
    config = load_billing_config()
    if config is None:
        return {"status": "disabled"}
    async with open_session() as session:
        book = await load_terms_book(session)
    unpriced = [
        spec
        for spec in BILLING_CATALOG.paid
        if (current := book.current_terms(spec.plan)).id is not None
        and current.stripe_price_id is None
        and spec.lookup_key is not None
    ]
    if not unpriced:
        return {"status": "fresh"}
    try:
        async with (
            asyncio.timeout(BILLING_SYNC_PRICES_TIMEOUT_SECONDS - 5),
            stripe_client(config) as stripe,
        ):
            listed = await stripe.list_prices([str(spec.lookup_key) for spec in unpriced])
    except (StripeError, TimeoutError) as exc:
        logger.warning(
            "Stripe price sync failed",
            status=exc.status if isinstance(exc, StripeError) else None,
            code=exc.code if isinstance(exc, StripeError) else "timeout",
        )
        return {"status": "failed"}
    recorded: set[BillingPlan] = set()
    async with open_session() as session:
        for raw in listed:
            price = _listed_price(raw)
            if price is not None and await stage_terms_price_id(
                session, price.plan, price_id=price.price_id, unit_amount=price.unit_amount
            ):
                recorded.add(price.plan)
        await session.commit()
    missing = sorted(spec.id for spec in unpriced if spec.plan not in recorded)
    if missing:
        logger.warning("Stripe has no price for the current terms of some plans", plans=missing)
    return {"status": "synced", "prices": len(recorded)}


async def _due_events(session: AsyncSession, now: datetime) -> list[UUID]:
    """Oldest first through the partial index; a failing row waits out its backoff, so it
    cannot crowd out newer events.
    """
    rows = await session.scalars(
        select(BillingEvent.id)
        .where(
            BillingEvent.processed_at.is_(None),
            BillingEvent.received_at < now - EVENT_RETRY_AFTER,
            or_(BillingEvent.next_attempt_at.is_(None), BillingEvent.next_attempt_at <= now),
        )
        .order_by(BillingEvent.received_at)
        .limit(_BATCH)
    )
    return list(rows)


async def _deleted_still_billing(session: AsyncSession, now: datetime) -> list[UUID]:
    """Deleted organizations whose subscription is live or whose checkout can still be paid."""
    rows = await session.scalars(
        select(BillingAccount.organization_id)
        .join(Organization, Organization.id == BillingAccount.organization_id)
        .where(
            Organization.deleted_at.is_not(None),
            or_(
                and_(
                    BillingAccount.stripe_subscription_id.is_not(None),
                    BillingAccount.status.not_in(ENDED_STATUSES),
                ),
                and_(
                    BillingAccount.pending_checkout_session_id.is_not(None),
                    BillingAccount.pending_checkout_expires_at > now,
                ),
            ),
        )
        .limit(_BATCH)
    )
    return list(rows)


async def _lapsed_comps(session: AsyncSession, now: datetime) -> list[UUID]:
    rows = await session.scalars(
        select(BillingAccount.organization_id)
        .where(
            BillingAccount.comp_plan.is_not(None),
            BillingAccount.comp_until.is_not(None),
            BillingAccount.comp_until <= now,
        )
        .order_by(BillingAccount.comp_until)
        .limit(_BATCH)
    )
    return list(rows)


async def _lapsed_special_terms(session: AsyncSession, now: datetime) -> list[UUID]:
    rows = await session.scalars(
        select(BillingAccount.organization_id)
        .where(BillingAccount.special_until.is_not(None), BillingAccount.special_until <= now)
        .order_by(BillingAccount.special_until)
        .limit(_BATCH)
    )
    return list(rows)


async def _unswept_terms(
    session: AsyncSession, now: datetime
) -> list[tuple[BillingPlan, UUID, UUID | None]]:
    """Current versions whose sweep stopped: unswept, and silent since the grace period. A
    running sweep beats after every batch, so only a dead or failed one is queued again, from
    the cursor it reached.
    """
    latest = aliased(BillingPlanTerms)
    newest = (
        select(func.max(latest.version))
        .where(latest.plan == BillingPlanTerms.plan)
        .correlate(BillingPlanTerms)
        .scalar_subquery()
    )
    last_sign = func.coalesce(BillingPlanTerms.caps_sweep_heartbeat_at, BillingPlanTerms.created_at)
    rows = await session.execute(
        select(BillingPlanTerms.plan, BillingPlanTerms.id, BillingPlanTerms.caps_sweep_cursor).where(
            BillingPlanTerms.caps_reapplied_at.is_(None),
            last_sign < now - SWEEP_RETRY_AFTER,
            BillingPlanTerms.version == newest,
        )
    )
    return [(row.plan, row.id, row.caps_sweep_cursor) for row in rows]


async def _expire(
    organization_id: UUID,
    now: datetime,
    stage: Callable[[AsyncSession, BillingAccount, datetime], Awaitable[bool]],
) -> int:
    """One organization's failure is logged and leaves the ones after it to run."""
    try:
        async with open_session() as session:
            account = await lock_billing_account(session, organization_id)
            expired = account is not None and await stage(session, account, now)
            await session.commit()
    except Exception as exc:
        logger.error(
            "Billing expiry failed",
            organization_id=str(organization_id),
            error_type=type(exc).__name__,
        )
        return 0
    return 1 if expired else 0


async def _enqueue(ref: JobRef, job_id: str, args: Mapping[str, Any]) -> int:
    try:
        result = await enqueue_job_reconnecting(ref, _job_id=job_id, **args)
    except Exception as exc:
        logger.warning("Billing job not queued", job=ref.name, error_type=type(exc).__name__)
        return 0
    if result.outcome == JobEnqueueOutcome.UNAVAILABLE:
        logger.warning("Billing job not queued", job=ref.name, reason=result.outcome.value)
    return 1 if result.outcome == JobEnqueueOutcome.ENQUEUED else 0


@dataclass(frozen=True, slots=True)
class ListedPrice:
    plan: BillingPlan
    price_id: str
    # Per seat per month in minor units.
    unit_amount: int


def _listed_price(raw: Mapping[str, Any]) -> ListedPrice | None:
    """Only an active flat monthly per-seat price in the catalog currency is sold."""
    lookup_key = text(raw.get("lookup_key"))
    spec = BILLING_CATALOG.by_lookup_key(lookup_key) if lookup_key else None
    price_id = text(raw.get("id"))
    unit_amount = integer(raw.get("unit_amount"))
    recurring = raw.get("recurring")
    if spec is None or price_id is None or unit_amount is None or not isinstance(recurring, Mapping):
        return None
    if (
        raw.get("active") is not True
        or raw.get("type") != _RECURRING
        or raw.get("currency") != BILLING_CATALOG.currency
        or recurring.get("interval") != BILLING_CATALOG.interval
        or recurring.get("interval_count") != 1
        or recurring.get("usage_type") != LICENSED
    ):
        logger.warning("Stripe price does not match the catalog", lookup_key=lookup_key)
        return None
    return ListedPrice(plan=spec.plan, price_id=price_id, unit_amount=unit_amount)
