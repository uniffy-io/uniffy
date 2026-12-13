"""Shared plumbing for billing jobs: the Stripe client, the acting owner and typed refusals."""

import asyncio
from collections.abc import Awaitable, Mapping
from datetime import datetime
from enum import StrEnum
from typing import Any
from uuid import UUID, uuid4

from loguru import logger
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.auth.membership import get_active_membership
from uniffy.core.errors import UNIFFYError
from uniffy.core.models.billing import BillingAccount, BillingPlan
from uniffy.core.models.login.organization_member import OrganizationRole
from uniffy.domains.billing.catalog import BILLING_CATALOG, PlanSpec
from uniffy.domains.billing.config import BillingConfig
from uniffy.domains.billing.entitlements import ENDED_STATUSES, PLAN_HOLDING_STATUSES
from uniffy.domains.billing.errors import (
    BillingActorRefusedError,
    BillingPlanNotSelfServeError,
    BillingReason,
)
from uniffy.domains.billing.jobs.contracts import BILLING_CALL_JOB_TIMEOUT_SECONDS, JobError
from uniffy.domains.billing.overview import has_subscription
from uniffy.domains.billing.stripe import StripeClient, StripeError, idempotency_key
from uniffy.domains.billing.stripe.objects import enabled, ref_id, text
from uniffy.domains.billing.sync import (
    SyncSource,
    parse_subscription,
    stage_subscription,
    stage_subscription_gone,
)

logger = logger.bind(component="billing.jobs.common")

# Fits inside the room each caller leaves after its own work.
PROMOTE_CARD_TIMEOUT_SECONDS = 8


class Adoption(StrEnum):
    APPLIED = "applied"
    # An ended subscription that is not the one the account holds.
    STALE = "stale_subscription"
    # A second live subscription beside the one the account holds; an operator cancels one, and
    # the event that found it stays unapplied until then.
    DUPLICATE = "duplicate_subscription"


def stripe_client(config: BillingConfig) -> StripeClient:
    return StripeClient(config.api_key)


def job_nonce(ctx: Mapping[str, Any]) -> str:
    """The ARQ job id: stable across a retry of one request, fresh for the next request."""
    job_id = ctx.get("job_id")
    return str(job_id) if job_id else uuid4().hex


def refusal(reason: str) -> JobError:
    return {"error": str(reason)}


async def run_call[T](operation: str, call: Awaitable[T]) -> T | JobError:
    """Bounds an API-waited call under the caller's wait and turns every failure into a reason."""
    try:
        async with asyncio.timeout(BILLING_CALL_JOB_TIMEOUT_SECONDS):
            return await call
    except UNIFFYError as exc:
        return refusal(exc.error_reason or BillingReason.PROVIDER_UNAVAILABLE)
    except StripeError as exc:
        logger.warning(
            "Stripe call failed",
            operation=operation,
            status=exc.status,
            error_type=exc.error_type,
            code=exc.code,
            param=exc.param,
        )
        return refusal(BillingReason.PROVIDER_UNAVAILABLE)
    except TimeoutError:
        logger.warning("Billing call ran out of time", operation=operation)
        return refusal(BillingReason.PROVIDER_UNAVAILABLE)
    except Exception as exc:
        # The type only: a local-variable traceback could carry the key or a payload.
        logger.error("Billing call failed", operation=operation, error_type=type(exc).__name__)
        return refusal(BillingReason.PROVIDER_UNAVAILABLE)


async def require_owner(session: AsyncSession, organization_id: UUID, actor_user_id: UUID) -> None:
    """The API gate checked the role before queueing; this catches a demotion since then."""
    membership = await get_active_membership(session, actor_user_id, organization_id)
    if membership is None or membership.role != OrganizationRole.OWNER:
        raise BillingActorRefusedError()


def require_self_serve(plan: str) -> PlanSpec:
    if plan not in BillingPlan:
        raise BillingPlanNotSelfServeError()
    spec = BILLING_CATALOG.plan(BillingPlan(plan))
    if not spec.self_serve:
        raise BillingPlanNotSelfServeError()
    return spec


async def adopt_subscription(
    session: AsyncSession,
    stripe: StripeClient,
    account: BillingAccount,
    subscription: Mapping[str, Any],
    now: datetime,
    *,
    source: SyncSource,
    actor_user_id: UUID | None = None,
) -> Adoption:
    """Applies a subscription to the account, adopting its id when the held one has ended."""
    incoming = parse_subscription(subscription)
    held = account.stripe_subscription_id
    if held is not None and held != incoming.subscription_id:
        # An ended one never replaces the one held, live or ended, so a replayed event for an
        # older subscription cannot switch the account back to it.
        if incoming.status in ENDED_STATUSES:
            return Adoption.STALE
        if has_subscription(account):
            # The row may lag a cancellation whose event has not arrived yet; Stripe decides.
            await refresh_subscription(session, stripe, account, now, source=source)
        if has_subscription(account):
            logger.error(
                "Second live subscription for one organization",
                organization_id=str(account.organization_id),
                held_subscription_id=held,
                subscription_id=incoming.subscription_id,
            )
            return Adoption.DUPLICATE
    await stage_subscription(
        session, account, subscription, now, source=source, actor_user_id=actor_user_id
    )
    return Adoption.APPLIED


async def promote_checkout_card(stripe: StripeClient, subscription: Mapping[str, Any]) -> None:
    """Checkout pins the card on the subscription, where it outranks the customer default the
    Portal edits; moved to the customer, a card the owner changes there pays the renewals.

    Only right when the checkout completes: later the customer default is the owner's own pick.
    Callers run it after the caps commit, so its Stripe writes hold no row lock.
    """
    payment_method = ref_id(subscription.get("default_payment_method"))
    customer_id = ref_id(subscription.get("customer"))
    subscription_id = text(subscription.get("id"))
    if (
        payment_method is None
        or customer_id is None
        or subscription_id is None
        # A first payment may still be confirming with the pinned card.
        or parse_subscription(subscription).status not in PLAN_HOLDING_STATUSES
        # Link is the merchant of record there and Stripe refuses to move the card.
        or enabled(subscription.get("managed_payments"))
    ):
        return
    try:
        async with asyncio.timeout(PROMOTE_CARD_TIMEOUT_SECONDS):
            await stripe.update_customer(
                customer_id,
                {"invoice_settings": {"default_payment_method": payment_method}},
                idempotency_key=idempotency_key("customer-card", customer_id, payment_method),
            )
            await stripe.update_subscription(
                subscription_id,
                # An empty value unsets it, so the customer default decides.
                {"default_payment_method": ""},
                idempotency_key=idempotency_key(
                    "subscription-card", subscription_id, payment_method
                ),
            )
    except (StripeError, TimeoutError) as exc:
        # The card keeps paying where it is; the owner can still pay through the portal.
        logger.warning(
            "Payment method not moved to the customer",
            status=exc.status if isinstance(exc, StripeError) else None,
            error_type=exc.error_type if isinstance(exc, StripeError) else "timeout",
            code=exc.code if isinstance(exc, StripeError) else None,
        )


async def refresh_subscription(
    session: AsyncSession,
    stripe: StripeClient,
    account: BillingAccount,
    now: datetime,
    *,
    source: SyncSource,
    actor_user_id: UUID | None = None,
) -> Mapping[str, Any] | None:
    """Re-reads the held subscription and applies it; None when Stripe no longer has it."""
    subscription = await read_held_subscription(
        session, stripe, account, now, source=source, actor_user_id=actor_user_id
    )
    if subscription is not None:
        await stage_subscription(
            session, account, subscription, now, source=source, actor_user_id=actor_user_id
        )
    return subscription


async def read_held_subscription(
    session: AsyncSession,
    stripe: StripeClient,
    account: BillingAccount,
    now: datetime,
    *,
    source: SyncSource,
    actor_user_id: UUID | None = None,
) -> Mapping[str, Any] | None:
    """Re-reads the held subscription without applying it, so a caller about to change it in
    Stripe writes the caps once, after Stripe answers. None when Stripe no longer has it, which
    is staged as canceled.
    """
    held = account.stripe_subscription_id
    if held is None:
        return None
    try:
        return await stripe.retrieve_subscription(held)
    except StripeError as exc:
        if not exc.not_found:
            raise
    await stage_subscription_gone(session, account, now, source=source, actor_user_id=actor_user_id)
    return None
