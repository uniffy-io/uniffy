"""An owner's increase that waits for its payment: where to pay it, and dropping it."""

from collections.abc import Mapping
from datetime import datetime
from typing import Any
from uuid import UUID

from loguru import logger
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.audit.actions import Action
from uniffy.core.models.billing import BillingAccount
from uniffy.domains.billing.audit import stage_billing_audit
from uniffy.domains.billing.catalog import BILLING_CATALOG
from uniffy.domains.billing.jobs.contracts import UpdateSubscriptionResult
from uniffy.domains.billing.pending import (
    INVOICE_PAYMENT_EXPAND,
    PaymentIssue,
    PendingChange,
    payment_issue,
)
from uniffy.domains.billing.stripe import StripeClient, StripeError, idempotency_key
from uniffy.domains.billing.stripe.objects import https_link
from uniffy.domains.billing.sync import SyncSource, parse_subscription, stage_subscription
from uniffy.domains.billing.terms import TermsBook

logger = logger.bind(component="billing.jobs.pending")


async def payment_hold(
    stripe: StripeClient, organization_id: UUID, pending: PendingChange
) -> UpdateSubscriptionResult:
    """The hosted page goes to the owner who asked and nowhere else; it is never stored."""
    url: str | None = None
    issue: PaymentIssue | None = None
    if pending.invoice_id is not None:
        try:
            invoice = await stripe.retrieve_invoice(
                pending.invoice_id, expand=[INVOICE_PAYMENT_EXPAND]
            )
        except StripeError as exc:
            # The change waits all the same; the owner page finds its invoice in the list.
            logger.warning(
                "Waiting change invoice not read",
                organization_id=str(organization_id),
                status=exc.status,
                code=exc.code,
            )
        else:
            url = https_link(invoice.get("hosted_invoice_url"))
            issue = payment_issue(invoice)
    logger.info(
        "Subscription change waits for payment",
        organization_id=str(organization_id),
        issue=issue.value if issue is not None else None,
    )
    return {
        "applied": False,
        "payment_pending": True,
        "payment_url": url,
        "payment_issue": issue.value if issue is not None else None,
    }


async def discard_pending(
    session: AsyncSession,
    stripe: StripeClient,
    account: BillingAccount,
    current: Mapping[str, Any],
    now: datetime,
    *,
    actor_user_id: UUID,
    book: TermsBook,
) -> bool:
    """Expects the account row locked and `current` read under it. Voiding the waiting change's
    invoice drops the change. False when none waits, or when it was paid meanwhile and applied.
    """
    pending = parse_subscription(current).pending
    subscription = current
    discarded = False
    if pending is not None and pending.invoice_id is not None:
        try:
            await stripe.void_invoice(
                pending.invoice_id,
                idempotency_key=idempotency_key("invoice-void", pending.invoice_id),
            )
            discarded = True
        except StripeError as exc:
            if exc.transient:
                raise
            # Paid or voided since the read; the subscription read next says which.
            logger.info(
                "Waiting change invoice not voided",
                organization_id=str(account.organization_id),
                status=exc.status,
                code=exc.code,
            )
        subscription = await stripe.retrieve_subscription(str(account.stripe_subscription_id))
    await stage_subscription(
        session,
        account,
        subscription,
        now,
        source=SyncSource.OWNER,
        actor_user_id=actor_user_id,
        book=book,
    )
    if discarded and pending is not None:
        await stage_billing_audit(
            session,
            account.organization_id,
            actor_user_id,
            tenant_action=Action.BILLING_PENDING_CHANGE_DISCARDED,
            platform_action=Action.SYSTEM_BILLING_PENDING_CHANGE_DISCARDED,
            details={
                "source": SyncSource.OWNER.value,
                "pending_plan": BILLING_CATALOG.plan(pending.plan).id,
                "pending_seats": pending.seats,
                "plan": BILLING_CATALOG.plan(account.plan).id,
                "seats": account.seats,
            },
        )
    return discarded
