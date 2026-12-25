"""Egress handlers that keep a Stripe customer's address the owner's, and end it at a purge."""

import asyncio
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from enum import StrEnum
from typing import Any
from uuid import UUID, uuid4

from loguru import logger
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.billing import BillingAccount
from uniffy.core.models.login.organization import Organization
from uniffy.domains.billing.accounts import lock_billing_account
from uniffy.domains.billing.config import load_billing_config
from uniffy.domains.billing.contact import (
    CustomerSettlement,
    customer_settlement,
    is_owner_address,
    load_owner_contact,
    stage_contact_backoff,
    stage_contact_offered,
    stage_customer_settled,
)
from uniffy.domains.billing.jobs.common import stripe_client
from uniffy.domains.billing.jobs.contracts import BILLING_CUSTOMER_TIMEOUT_SECONDS
from uniffy.domains.billing.overview import checkout_open, has_subscription
from uniffy.domains.billing.stripe import StripeClient, StripeError, idempotency_key
from uniffy.domains.billing.stripe.objects import text
from uniffy.infrastructure.database import open_session
from uniffy.vendor.arq import Retry

logger = logger.bind(component="billing.jobs.customer")

# ARQ retries a Stripe outage this often before the reconcile schedule takes over.
CUSTOMER_JOB_MAX_TRIES = 3
# Room under the ARQ deadline to record a failure.
_WORK_SECONDS = BILLING_CUSTOMER_TIMEOUT_SECONDS - 10
# Stripe unsets a field sent empty; one left out keeps its value.
_UNSET = ""


class CustomerOutcome(StrEnum):
    DISABLED = "disabled"
    # Nothing to do any more: done already, restored, or still being billed.
    SKIPPED = "skipped"
    UPDATED = "updated"
    # The owner entered this address at Stripe, so it is not ours to replace.
    KEPT = "kept"
    # Stripe has no such customer any more.
    GONE = "gone"
    DELETED = "deleted"
    CLEARED = "cleared"
    DEFERRED = "deferred"


_Work = Callable[[AsyncSession, StripeClient, BillingAccount, str], Awaitable[CustomerOutcome]]


async def sync_contact(ctx: dict[str, Any], organization_id: str) -> dict[str, str]:
    """Gives the customer the current owner's address after the organization changed hands."""
    return await _run(ctx, "sync_contact", UUID(organization_id), _sync)


async def settle_customer(ctx: dict[str, Any], organization_id: str) -> dict[str, str]:
    """Ends the customer of a deleted organization, which the purge waits for: deleted when it
    never had an invoice, else kept without its address, because the invoices must stay.
    """
    return await _run(ctx, "settle_customer", UUID(organization_id), _settle)


async def _run(
    ctx: dict[str, Any], operation: str, organization_id: UUID, work: _Work
) -> dict[str, str]:
    config = load_billing_config()
    if config is None:
        return {"status": CustomerOutcome.DISABLED.value}
    try:
        async with (
            asyncio.timeout(_WORK_SECONDS),
            open_session() as session,
            stripe_client(config) as stripe,
        ):
            account = await lock_billing_account(session, organization_id)
            if account is None or account.stripe_customer_id is None:
                return {"status": CustomerOutcome.SKIPPED.value}
            outcome = await work(session, stripe, account, account.stripe_customer_id)
            await session.commit()
    except (StripeError, TimeoutError) as exc:
        logger.warning(
            "Stripe customer left for retry",
            operation=operation,
            organization_id=str(organization_id),
            status=exc.status if isinstance(exc, StripeError) else None,
            code=exc.code if isinstance(exc, StripeError) else "timeout",
        )
        transient = not isinstance(exc, StripeError) or exc.transient
        job_try = int(ctx.get("job_try") or 1)
        if transient and job_try < CUSTOMER_JOB_MAX_TRIES:
            raise Retry(defer=job_try * 10) from None
        await _back_off(organization_id, settling=work is _settle)
        return {"status": CustomerOutcome.DEFERRED.value}
    if outcome is not CustomerOutcome.SKIPPED:
        logger.info(
            "Stripe customer reviewed",
            operation=operation,
            organization_id=str(organization_id),
            outcome=outcome.value,
        )
    return {"status": outcome.value}


async def _sync(
    session: AsyncSession, stripe: StripeClient, account: BillingAccount, customer_id: str
) -> CustomerOutcome:
    organization_id = account.organization_id
    deleted_at = await session.scalar(
        select(Organization.deleted_at).where(Organization.id == organization_id)
    )
    contact = await load_owner_contact(session, organization_id)
    if deleted_at is not None or contact.offered_digest == contact.digest:
        return CustomerOutcome.SKIPPED
    customer = await stripe.retrieve_customer(customer_id)
    await stage_contact_offered(session, organization_id, contact)
    if customer is None:
        return CustomerOutcome.GONE
    held = text(customer.get("email"))
    if held is not None and not await is_owner_address(session, organization_id, contact, held):
        return CustomerOutcome.KEPT
    if (held or _UNSET).lower() != (contact.email or _UNSET).lower():
        await _set_email(stripe, customer_id, contact.email or _UNSET)
    return CustomerOutcome.UPDATED


async def _settle(
    session: AsyncSession, stripe: StripeClient, account: BillingAccount, customer_id: str
) -> CustomerOutcome:
    now = datetime.now(UTC)
    if (
        has_subscription(account)
        or checkout_open(account, now)
        or await customer_settlement(session, account, now) is not CustomerSettlement.PENDING
    ):
        return CustomerOutcome.SKIPPED
    if await stripe.retrieve_customer(customer_id) is None:
        account.stripe_customer_id = None
        return CustomerOutcome.GONE
    if await stripe.has_invoices(customer_id):
        await _set_email(stripe, customer_id, _UNSET)
        await stage_customer_settled(session, account.organization_id)
        return CustomerOutcome.CLEARED
    try:
        await stripe.delete_customer(customer_id)
    except StripeError as exc:
        # A run whose commit was lost had deleted it already.
        if not exc.not_found:
            raise
    account.stripe_customer_id = None
    return CustomerOutcome.DELETED


async def _set_email(stripe: StripeClient, customer_id: str, email: str) -> None:
    await stripe.update_customer(
        customer_id,
        {"email": email},
        # Repeating it is harmless, while a key built from the address would make Stripe replay
        # an old answer when ownership comes back within a day, and change nothing.
        idempotency_key=idempotency_key("customer-email", customer_id, uuid4().hex),
    )


async def _back_off(organization_id: UUID, *, settling: bool) -> None:
    try:
        async with open_session() as session:
            await stage_contact_backoff(
                session, organization_id, datetime.now(UTC), settling=settling
            )
            await session.commit()
    except Exception as exc:
        # The sweep then asks again a minute later instead of an hour later.
        logger.warning("Stripe customer backoff not recorded", error_type=type(exc).__name__)
