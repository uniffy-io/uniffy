"""Durable egress handlers applying stored Stripe events and ending deleted organizations' plans."""

import asyncio
from collections.abc import Awaitable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from enum import StrEnum
from typing import Any
from uuid import UUID

from loguru import logger
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.billing import BillingAccount, BillingEvent
from uniffy.core.models.login.organization import Organization
from uniffy.domains.billing.accounts import (
    lock_billing_account,
    lock_billing_account_by_customer,
)
from uniffy.domains.billing.config import BillingConfig, load_billing_config
from uniffy.domains.billing.jobs.checkout import close_pending_checkout
from uniffy.domains.billing.jobs.common import (
    Adoption,
    adopt_subscription,
    promote_checkout_card,
    refresh_subscription,
    stripe_client,
)
from uniffy.domains.billing.jobs.contracts import BILLING_APPLY_EVENT_TIMEOUT_SECONDS
from uniffy.domains.billing.metrics import BILLING_EVENTS_PROCESSED, OTHER_EVENT_TYPE, EventOutcome
from uniffy.domains.billing.overview import checkout_open, has_subscription
from uniffy.domains.billing.stripe import StripeClient, StripeError
from uniffy.domains.billing.stripe.objects import (
    INVOICE_EVENT_TYPES,
    SUBSCRIPTION_EVENT_TYPES,
    StripeEventType,
    handled_event_type,
    invoice_subscription_id,
    metadata,
    ref_id,
    text,
)
from uniffy.domains.billing.sync import (
    SubscriptionRefused,
    SyncSource,
    stage_subscription,
    stage_subscription_gone,
)
from uniffy.infrastructure.database import open_session
from uniffy.vendor.arq import Retry

logger = logger.bind(component="billing.jobs.events")

# ARQ retries a Stripe outage this often before the reconcile schedule takes over.
EVENT_JOB_MAX_TRIES = 3
# The reconcile sweep waits this long after a failure, doubling per failure up to the cap.
EVENT_RETRY_BASE = timedelta(minutes=1)
EVENT_RETRY_CAP = timedelta(hours=1)
# Room under the ARQ deadline to record a failure, or to move the checkout card, after the work.
_WORK_SECONDS = BILLING_APPLY_EVENT_TIMEOUT_SECONDS - 10
# Stripe refuses a malformed or unknown object id the same way every time.
_PERMANENT_STATUSES = frozenset({400, 404})


class EventResult(StrEnum):
    """Why a processed event changed nothing; stored in `billing_events.last_error_code`."""

    UNSUPPORTED = "unsupported_type"
    UNRESOLVED = "unresolved_organization"
    CUSTOMER_MISMATCH = "customer_mismatch"
    NO_SUBSCRIPTION = "no_subscription"
    STALE = Adoption.STALE.value


@dataclass(frozen=True, slots=True)
class _Processed:
    result: EventResult | None
    # A completed checkout's subscription whose card moves once the event commits.
    checkout_subscription: Mapping[str, Any] | None = None


class _Deferred(Exception):
    """The event stays unprocessed for a retry; `code` is recorded on its row."""

    def __init__(self, code: str, *, retry: bool) -> None:
        self.code = code[:40]
        self.retry = retry
        super().__init__(self.code)


def retry_delay(attempts: int) -> timedelta:
    """How long the sweep leaves an event alone after its `attempts`-th failure."""
    doublings = min(max(attempts - 1, 0), 6)
    return min(EVENT_RETRY_BASE * 2**doublings, EVENT_RETRY_CAP)


async def apply_event(ctx: dict[str, Any], billing_event_id: str) -> dict[str, str]:
    config = load_billing_config()
    if config is None:
        return {"status": "disabled"}
    event_id = UUID(billing_event_id)
    label = OTHER_EVENT_TYPE
    try:
        async with (
            asyncio.timeout(_WORK_SECONDS),
            open_session() as session,
            stripe_client(config) as stripe,
        ):
            event = await session.scalar(
                select(BillingEvent)
                .where(BillingEvent.id == event_id)
                .with_for_update(skip_locked=True)
            )
            # Gone, already applied, or another job holds it right now.
            if event is None or event.processed_at is not None:
                return {"status": "skipped"}
            kind = handled_event_type(event.type)
            label = kind.value if kind is not None else OTHER_EVENT_TYPE
            processed = await _deferring(_process(session, stripe, event, kind))
            event.processed_at = datetime.now(UTC)
            event.attempts += 1
            event.last_error_code = processed.result.value if processed.result else None
            event.next_attempt_at = None
            await session.commit()
    except _Deferred as deferred:
        return await _defer(ctx, event_id, label, deferred)
    except TimeoutError:
        return await _defer(ctx, event_id, label, _Deferred("timeout", retry=True))
    except Exception as exc:
        await _record_failure(event_id, "internal")
        BILLING_EVENTS_PROCESSED.labels(type=label, outcome=EventOutcome.FAILED).inc()
        logger.error(
            "Billing event apply failed",
            billing_event_id=billing_event_id,
            error_type=type(exc).__name__,
        )
        raise
    if processed.checkout_subscription is not None:
        await _promote_card(config, processed.checkout_subscription)
    result = processed.result
    outcome = EventOutcome.APPLIED if result is None else EventOutcome.IGNORED
    BILLING_EVENTS_PROCESSED.labels(type=label, outcome=outcome).inc()
    if result is not None:
        logger.info(
            "Billing event changed nothing",
            billing_event_id=billing_event_id,
            event_type=label,
            result=result.value,
        )
    return {"status": outcome.value}


async def cancel_for_deleted_org(ctx: dict[str, Any], organization_id: str) -> dict[str, str]:
    """Stops billing a deleted organization at once: its open checkout expires and its
    subscription ends. A restore brings it back on Free.
    """
    config = load_billing_config()
    if config is None:
        return {"status": "disabled"}
    org_id = UUID(organization_id)
    try:
        async with (
            asyncio.timeout(_WORK_SECONDS),
            open_session() as session,
            stripe_client(config) as stripe,
        ):
            account = await lock_billing_account(session, org_id)
            now = datetime.now(UTC)
            if account is None or not (has_subscription(account) or checkout_open(account, now)):
                return {"status": "skipped"}
            deleted_at = await session.scalar(
                select(Organization.deleted_at).where(Organization.id == org_id)
            )
            # Restored before the cancel ran: the subscription keeps billing as before.
            if deleted_at is None:
                return {"status": "skipped"}
            source = SyncSource.ORGANIZATION_DELETED
            if checkout_open(account, now):
                await close_pending_checkout(session, stripe, account, source=source)
            if has_subscription(account):
                await _cancel(session, stripe, account)
            await session.commit()
    except (StripeError, TimeoutError) as exc:
        transient = not isinstance(exc, StripeError) or exc.transient
        logger.warning(
            "Billing stop for a deleted organization failed",
            organization_id=organization_id,
            status=exc.status if isinstance(exc, StripeError) else None,
            code=exc.code if isinstance(exc, StripeError) else "timeout",
        )
        job_try = int(ctx.get("job_try") or 1)
        if transient and job_try < EVENT_JOB_MAX_TRIES:
            raise Retry(defer=job_try * 10) from None
        # The reconcile schedule finds the open checkout or live subscription again.
        return {"status": "deferred"}
    logger.info("Billing stopped for a deleted organization", organization_id=organization_id)
    return {"status": "canceled"}


async def _cancel(session: AsyncSession, stripe: StripeClient, account: BillingAccount) -> None:
    subscription_id = str(account.stripe_subscription_id)
    now = datetime.now(UTC)
    source = SyncSource.ORGANIZATION_DELETED
    try:
        canceled = await stripe.cancel_subscription(subscription_id)
    except StripeError as exc:
        if exc.transient:
            raise
        if exc.not_found:
            await stage_subscription_gone(session, account, now, source=source)
            return
        # Most often already canceled; the subscription itself says what Stripe holds.
        await refresh_subscription(session, stripe, account, now, source=source)
        return
    await stage_subscription(session, account, canceled, now, source=source)


async def _promote_card(config: BillingConfig, subscription: Mapping[str, Any]) -> None:
    """After the commit, outside the work deadline: the event is applied whatever happens here."""
    async with stripe_client(config) as stripe:
        await promote_checkout_card(stripe, subscription)


async def _defer(
    ctx: dict[str, Any], event_id: UUID, label: str, deferred: _Deferred
) -> dict[str, str]:
    await _record_failure(event_id, deferred.code)
    BILLING_EVENTS_PROCESSED.labels(type=label, outcome=EventOutcome.FAILED).inc()
    logger.warning(
        "Billing event left for retry", billing_event_id=str(event_id), code=deferred.code
    )
    job_try = int(ctx.get("job_try") or 1)
    if deferred.retry and job_try < EVENT_JOB_MAX_TRIES:
        raise Retry(defer=job_try * 10)
    return {"status": "deferred", "code": deferred.code}


async def _deferring(call: Awaitable[_Processed]) -> _Processed:
    try:
        return await call
    except StripeError as exc:
        raise _Deferred(exc.short_code, retry=exc.transient) from None
    except SubscriptionRefused as exc:
        # A price outside the catalog or a new Stripe status needs a release, not a retry
        # storm; the row stays unprocessed so the age alert fires.
        raise _Deferred(exc.code, retry=False) from None


async def _process(
    session: AsyncSession,
    stripe: StripeClient,
    event: BillingEvent,
    kind: StripeEventType | None,
) -> _Processed:
    """Re-reads Stripe rather than trusting the payload or the delivery order."""
    if kind is None:
        return _Processed(EventResult.UNSUPPORTED)
    try:
        located = await _locate(session, stripe, event, kind)
        if isinstance(located, EventResult):
            return _Processed(located)
        account, subscription_id = located
        event.organization_id = account.organization_id
        # Read under the account lock, so the last writer holds the newest state.
        subscription = await stripe.retrieve_subscription(subscription_id)
    except StripeError as exc:
        if exc.status in _PERMANENT_STATUSES:
            return _Processed(EventResult.NO_SUBSCRIPTION)
        raise
    adoption = await adopt_subscription(
        session, stripe, account, subscription, datetime.now(UTC), source=SyncSource.WEBHOOK
    )
    if adoption is Adoption.DUPLICATE:
        # Two subscriptions bill one organization. Left unapplied, the event keeps the age alert
        # firing and adopts the survivor once an operator cancels one of them, including after
        # the organization is deleted and only the held one was canceled.
        raise _Deferred(adoption.value, retry=False)
    if adoption is not Adoption.APPLIED:
        return _Processed(EventResult(adoption.value))
    if kind is StripeEventType.CHECKOUT_SESSION_COMPLETED:
        return _Processed(None, checkout_subscription=subscription)
    return _Processed(None)


async def _locate(
    session: AsyncSession,
    stripe: StripeClient,
    event: BillingEvent,
    kind: StripeEventType,
) -> tuple[BillingAccount, str] | EventResult:
    """The locked account an event belongs to and the subscription it is about."""
    if kind is StripeEventType.CHECKOUT_SESSION_COMPLETED:
        checkout = await stripe.retrieve_checkout_session(event.stripe_object_id)
        organization_id = _uuid(checkout.get("client_reference_id")) or _uuid(
            metadata(checkout).get("organization_id")
        )
        account = await lock_billing_account(session, organization_id) if organization_id else None
        if account is None or account.stripe_customer_id is None:
            return EventResult.UNRESOLVED
        if ref_id(checkout.get("customer")) != account.stripe_customer_id:
            return EventResult.CUSTOMER_MISMATCH
        subscription_id = ref_id(checkout.get("subscription"))
        if subscription_id is None:
            return EventResult.NO_SUBSCRIPTION
        if account.pending_checkout_session_id == text(checkout.get("id")):
            account.pending_checkout_session_id = None
            account.pending_checkout_expires_at = None
        return account, subscription_id
    if kind in SUBSCRIPTION_EVENT_TYPES:
        subscription = await stripe.retrieve_subscription(event.stripe_object_id)
        account = await lock_billing_account_by_customer(
            session, ref_id(subscription.get("customer"))
        )
        return EventResult.UNRESOLVED if account is None else (account, event.stripe_object_id)
    if kind in INVOICE_EVENT_TYPES:
        invoice = await stripe.retrieve_invoice(event.stripe_object_id)
        subscription_id = invoice_subscription_id(invoice)
        if subscription_id is None:
            return EventResult.NO_SUBSCRIPTION
        account = await lock_billing_account_by_customer(session, ref_id(invoice.get("customer")))
        return EventResult.UNRESOLVED if account is None else (account, subscription_id)
    return EventResult.UNSUPPORTED


async def _record_failure(event_id: UUID, code: str) -> None:
    """Counts the failure and backs the event off before the sweep queues it again."""
    try:
        async with open_session() as session:
            attempts = await session.scalar(
                update(BillingEvent)
                .where(BillingEvent.id == event_id, BillingEvent.processed_at.is_(None))
                .values(attempts=BillingEvent.attempts + 1, last_error_code=code[:40])
                .returning(BillingEvent.attempts)
            )
            if attempts is not None:
                await session.execute(
                    update(BillingEvent)
                    .where(BillingEvent.id == event_id)
                    .values(next_attempt_at=datetime.now(UTC) + retry_delay(attempts))
                )
            await session.commit()
    except Exception as exc:
        logger.warning("Billing event failure not recorded", error_type=type(exc).__name__)


def _uuid(value: Any) -> UUID | None:
    raw = text(value)
    if raw is None:
        return None
    try:
        return UUID(raw)
    except ValueError:
        return None
