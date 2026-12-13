"""Waiting on the egress billing jobs and reading their answers in the API process."""

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from enum import StrEnum
from typing import Any

from loguru import logger

from uniffy.core.jobs import JobRef, run_job_and_wait
from uniffy.core.models.billing import BillingPlan
from uniffy.domains.billing.errors import BillingProviderUnavailableError, billing_error
from uniffy.domains.billing.jobs.contracts import (
    BILLING_CALL_JOB_TIMEOUT_SECONDS,
    BILLING_CALL_WAIT_SECONDS,
)
from uniffy.domains.billing.pending import PaymentIssue
from uniffy.domains.billing.stripe.objects import https_link

logger = logger.bind(component="billing.calls")

# A job that starts later could still be running when the caller stops waiting, and then
# apply a change the owner was told had failed.
_START_WITHIN_SECONDS = BILLING_CALL_WAIT_SECONDS - BILLING_CALL_JOB_TIMEOUT_SECONDS
_PRICE_ID_PREFIX = "price_"


class InvoiceStatus(StrEnum):
    DRAFT = "draft"
    OPEN = "open"
    PAID = "paid"
    UNCOLLECTIBLE = "uncollectible"
    VOID = "void"


@dataclass(frozen=True, slots=True)
class Invoice:
    id: str
    number: str
    status: InvoiceStatus | None
    amount_due: int
    currency: str
    created_at: datetime
    period_start: datetime | None
    period_end: datetime | None
    hosted_invoice_url: str | None
    invoice_pdf_url: str | None


@dataclass(frozen=True, slots=True)
class PaymentHold:
    """An increase waiting for its payment; the hosted page is for the owner who asked only."""

    # None when Stripe did not say why.
    issue: PaymentIssue | None
    url: str | None


@dataclass(frozen=True, slots=True)
class SubscriptionPreview:
    plan: BillingPlan
    seats: int
    # An increase is charged at once; a decrease is credited on the next invoice.
    increase: bool
    charged_now: int
    next_invoice_credit: int
    next_amount: int
    currency: str
    next_at: datetime | None


async def call_billing_job(ref: JobRef, args: Mapping[str, Any]) -> dict[str, Any]:
    """Raises the typed refusal a job answered with; no answer reads as provider unavailable."""
    try:
        result = await run_job_and_wait(
            ref,
            timeout=BILLING_CALL_WAIT_SECONDS,
            _expires=_START_WITHIN_SECONDS,
            **args,
        )
    except Exception as exc:
        # The type only: a worker exception may carry provider text.
        logger.warning("Billing call got no answer", job=ref.name, error_type=type(exc).__name__)
        raise BillingProviderUnavailableError() from None
    if not isinstance(result, dict):
        raise _malformed(ref)
    error = result.get("error")
    if error is not None:
        raise billing_error(str(error))
    return result


def read_url(ref: JobRef, result: Mapping[str, Any]) -> str:
    url = https_link(result.get("url"))
    if url is None:
        raise _malformed(ref)
    return url


def read_applied(ref: JobRef, result: Mapping[str, Any]) -> bool:
    applied = result.get("applied")
    if not isinstance(applied, bool):
        raise _malformed(ref)
    return applied


def read_payment_hold(ref: JobRef, result: Mapping[str, Any]) -> PaymentHold | None:
    """None when the change applied; else where and why it waits for payment."""
    read_applied(ref, result)
    if result.get("payment_pending") is not True:
        return None
    issue = result.get("payment_issue")
    return PaymentHold(
        issue=PaymentIssue(issue) if issue in PaymentIssue else None,
        url=https_link(result.get("payment_url")),
    )


def read_price_id(ref: JobRef, result: Mapping[str, Any]) -> str:
    price_id = result.get("price_id")
    if not isinstance(price_id, str) or not price_id.startswith(_PRICE_ID_PREFIX):
        raise _malformed(ref)
    return price_id


def read_moved(ref: JobRef, result: Mapping[str, Any]) -> bool:
    moved = result.get("moved")
    if not isinstance(moved, bool):
        raise _malformed(ref)
    return moved


def read_preview(
    ref: JobRef, result: Mapping[str, Any], plan: BillingPlan, seats: int
) -> SubscriptionPreview:
    increase = result.get("increase")
    charged_now = _int(result.get("charged_now"))
    next_invoice_credit = _int(result.get("next_invoice_credit"))
    next_amount = _int(result.get("next_amount"))
    currency = result.get("currency")
    next_at = result.get("next_at")
    if (
        not isinstance(increase, bool)
        or charged_now is None
        or next_invoice_credit is None
        or next_amount is None
        or not isinstance(currency, str)
    ):
        raise _malformed(ref)
    return SubscriptionPreview(
        plan=plan,
        seats=seats,
        increase=increase,
        charged_now=charged_now,
        next_invoice_credit=next_invoice_credit,
        next_amount=next_amount,
        currency=currency,
        next_at=_epoch(next_at),
    )


def read_invoices(ref: JobRef, result: Mapping[str, Any]) -> list[Invoice]:
    rows = result.get("invoices")
    if not isinstance(rows, list):
        raise _malformed(ref)
    invoices = [invoice for row in rows if (invoice := _invoice(row)) is not None]
    if len(invoices) != len(rows):
        logger.warning("Skipped malformed invoice rows", skipped=len(rows) - len(invoices))
    return invoices


def _invoice(row: Any) -> Invoice | None:
    if not isinstance(row, dict):
        return None
    invoice_id = row.get("id")
    amount_due = _int(row.get("amount_due"))
    currency = row.get("currency")
    created_at = _epoch(row.get("created"))
    if (
        not isinstance(invoice_id, str)
        or amount_due is None
        or not isinstance(currency, str)
        or created_at is None
    ):
        return None
    number = row.get("number")
    status = row.get("status")
    return Invoice(
        id=invoice_id,
        # Stripe numbers an invoice only once it is finalized.
        number=number if isinstance(number, str) else "",
        status=InvoiceStatus(status) if status in InvoiceStatus else None,
        amount_due=amount_due,
        currency=currency,
        created_at=created_at,
        period_start=_epoch(row.get("period_start")),
        period_end=_epoch(row.get("period_end")),
        hosted_invoice_url=https_link(row.get("hosted_invoice_url")),
        invoice_pdf_url=https_link(row.get("invoice_pdf")),
    )


def _int(value: Any) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    return value


def _epoch(value: Any) -> datetime | None:
    seconds = _int(value)
    if seconds is None:
        return None
    return datetime.fromtimestamp(seconds, UTC)


def _malformed(ref: JobRef) -> BillingProviderUnavailableError:
    logger.warning("Billing call answered in an unexpected shape", job=ref.name)
    return BillingProviderUnavailableError()
