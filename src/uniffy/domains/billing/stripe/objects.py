"""Reading the few Stripe object fields billing relies on, tolerant of expanded references."""

from collections.abc import Mapping
from datetime import UTC, datetime
from enum import StrEnum
from typing import Any


class StripeEventType(StrEnum):
    """The webhook events billing stores; every other type is acknowledged and dropped."""

    CHECKOUT_SESSION_COMPLETED = "checkout.session.completed"
    SUBSCRIPTION_CREATED = "customer.subscription.created"
    SUBSCRIPTION_UPDATED = "customer.subscription.updated"
    SUBSCRIPTION_DELETED = "customer.subscription.deleted"
    # Stripe drops an unpaid change, voiding its invoice, without a subscription.updated event.
    SUBSCRIPTION_PENDING_UPDATE_EXPIRED = "customer.subscription.pending_update_expired"
    SUBSCRIPTION_PENDING_UPDATE_APPLIED = "customer.subscription.pending_update_applied"
    INVOICE_PAID = "invoice.paid"
    INVOICE_PAYMENT_FAILED = "invoice.payment_failed"


SUBSCRIPTION_EVENT_TYPES = frozenset({
    StripeEventType.SUBSCRIPTION_CREATED,
    StripeEventType.SUBSCRIPTION_UPDATED,
    StripeEventType.SUBSCRIPTION_DELETED,
    StripeEventType.SUBSCRIPTION_PENDING_UPDATE_EXPIRED,
    StripeEventType.SUBSCRIPTION_PENDING_UPDATE_APPLIED,
})
INVOICE_EVENT_TYPES = frozenset({
    StripeEventType.INVOICE_PAID,
    StripeEventType.INVOICE_PAYMENT_FAILED,
})


class CheckoutStatus(StrEnum):
    OPEN = "open"
    COMPLETE = "complete"
    EXPIRED = "expired"


CHECKOUT_MODE_SUBSCRIPTION = "subscription"
_EXCLUSIVE_TAX = "exclusive"
_HTTPS = "https://"


def handled_event_type(value: str) -> StripeEventType | None:
    try:
        return StripeEventType(value)
    except ValueError:
        return None


def ref_id(value: Any) -> str | None:
    """The id of a reference Stripe returns either as a string or as an expanded object."""
    if isinstance(value, str) and value:
        return value
    if isinstance(value, Mapping):
        inner = value.get("id")
        return inner if isinstance(inner, str) and inner else None
    return None


def text(value: Any) -> str | None:
    return value if isinstance(value, str) and value else None


def https_link(value: Any) -> str | None:
    """A Stripe page or file link the browser opens; any other scheme never reaches it."""
    url = text(value)
    return url if url is not None and url.startswith(_HTTPS) else None


def integer(value: Any) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def timestamp(value: Any) -> datetime | None:
    seconds = integer(value)
    return datetime.fromtimestamp(seconds, UTC) if seconds is not None else None


def epoch_seconds(value: datetime | None) -> int | None:
    return int(value.timestamp()) if value is not None else None


def enabled(setting: Any) -> bool:
    """Stripe's `{"enabled": true}` switches, such as `managed_payments` or `automatic_tax`."""
    return isinstance(setting, Mapping) and setting.get("enabled") is True


def metadata(source: Mapping[str, Any]) -> Mapping[str, Any]:
    value = source.get("metadata")
    return value if isinstance(value, Mapping) else {}


def invoice_subscription_id(invoice: Mapping[str, Any]) -> str | None:
    """Recent API versions nest the subscription under `parent`; older ones kept it top level."""
    parent = invoice.get("parent")
    if isinstance(parent, Mapping):
        details = parent.get("subscription_details")
        if isinstance(details, Mapping):
            found = ref_id(details.get("subscription"))
            if found is not None:
                return found
    return ref_id(invoice.get("subscription"))


def is_proration(line: Mapping[str, Any]) -> bool:
    if line.get("proration") is True:
        return True
    parent = line.get("parent")
    if not isinstance(parent, Mapping):
        return False
    kind = parent.get("type")
    details = parent.get(kind) if isinstance(kind, str) else None
    return isinstance(details, Mapping) and details.get("proration") is True


def invoice_lines(invoice: Mapping[str, Any]) -> list[Mapping[str, Any]]:
    lines = invoice.get("lines")
    data = lines.get("data") if isinstance(lines, Mapping) else None
    return [line for line in data if isinstance(line, Mapping)] if isinstance(data, list) else []


def billed_line_not_embedded(invoice: Mapping[str, Any]) -> bool:
    """Stripe embeds an invoice's first lines only and lists pending prorations before the
    subscription's own line, so many changes in one period push that line past the cut.
    """
    lines = invoice.get("lines")
    if not isinstance(lines, Mapping) or lines.get("has_more") is not True:
        return False
    return all(is_proration(line) for line in invoice_lines(invoice))


def line_period(line: Mapping[str, Any]) -> tuple[int | None, int | None]:
    period = line.get("period")
    if not isinstance(period, Mapping):
        return None, None
    return integer(period.get("start")), integer(period.get("end"))


def line_total(line: Mapping[str, Any]) -> int:
    """The line with its exclusive tax, the way it adds up to the invoice total; inclusive
    tax already sits inside the amount.
    """
    taxes = line.get("taxes")
    exclusive = sum(
        integer(tax.get("amount")) or 0
        for tax in (taxes if isinstance(taxes, list) else [])
        if isinstance(tax, Mapping) and tax.get("tax_behavior") == _EXCLUSIVE_TAX
    )
    return (integer(line.get("amount")) or 0) + exclusive


def invoice_service_period(invoice: Mapping[str, Any]) -> tuple[int | None, int | None]:
    """The span the invoice bills for. The invoice's own period is the usage window that closed
    with it, which on a subscription's first invoice is a single instant.
    """
    lines = invoice_lines(invoice)
    billed = [line for line in lines if not is_proration(line)] or lines
    starts = [start for start, _ in map(line_period, billed) if start is not None]
    ends = [end for _, end in map(line_period, billed) if end is not None]
    if starts and ends:
        return min(starts), max(ends)
    return integer(invoice.get("period_start")), integer(invoice.get("period_end"))
