"""A plan or seat increase Stripe holds until its invoice is paid, and why the charge stopped."""

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum
from typing import Any

from uniffy.core.models.billing import BillingAccount, BillingPlan
from uniffy.domains.billing.stripe.objects import text

# Read with the open invoice, so one call says whether the bank asks or the card refused.
INVOICE_PAYMENT_EXPAND = "payments.data.payment.payment_intent"
_REQUIRES_ACTION = "requires_action"


@dataclass(frozen=True, slots=True)
class PendingChange:
    plan: BillingPlan
    seats: int
    expires_at: datetime
    # The open invoice whose payment applies the change.
    invoice_id: str | None


class PaymentIssue(StrEnum):
    """Why the charge for a change did not go through."""

    # The bank asks the customer to confirm, for example with 3D Secure.
    AUTHENTICATION_REQUIRED = "authentication_required"
    DECLINED = "declined"


def stored_pending_change(account: BillingAccount, now: datetime) -> PendingChange | None:
    """Past its expiry Stripe has dropped the change, so it reads as none before the event lands."""
    plan = account.pending_change_plan
    seats = account.pending_change_seats
    expires_at = account.pending_change_expires_at
    if plan is None or seats is None or expires_at is None or expires_at <= now:
        return None
    return PendingChange(
        plan=plan, seats=seats, expires_at=expires_at, invoice_id=account.pending_change_invoice_id
    )


def stage_pending_change(account: BillingAccount, pending: PendingChange | None) -> None:
    account.pending_change_plan = pending.plan if pending is not None else None
    account.pending_change_seats = pending.seats if pending is not None else None
    account.pending_change_expires_at = pending.expires_at if pending is not None else None
    account.pending_change_invoice_id = pending.invoice_id if pending is not None else None


def payment_issue(invoice: Mapping[str, Any]) -> PaymentIssue:
    """Read from the invoice's payment intents; anything but a request to authenticate reads as
    declined, since paying on the hosted page settles both.
    """
    payments = invoice.get("payments")
    rows = payments.get("data") if isinstance(payments, Mapping) else None
    for row in rows if isinstance(rows, list) else []:
        payment = row.get("payment") if isinstance(row, Mapping) else None
        intent = payment.get("payment_intent") if isinstance(payment, Mapping) else None
        if isinstance(intent, Mapping) and text(intent.get("status")) == _REQUIRES_ACTION:
            return PaymentIssue.AUTHENTICATION_REQUIRED
    return PaymentIssue.DECLINED
