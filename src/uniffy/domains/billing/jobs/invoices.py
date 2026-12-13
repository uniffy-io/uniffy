"""The organization's recent invoices, read live from Stripe for the billing page."""

from collections.abc import Mapping
from typing import Any
from uuid import UUID

from uniffy.domains.billing.accounts import get_billing_account
from uniffy.domains.billing.config import BillingConfig
from uniffy.domains.billing.jobs.common import stripe_client
from uniffy.domains.billing.jobs.contracts import InvoiceRow, ListInvoicesResult
from uniffy.domains.billing.stripe.objects import (
    https_link,
    integer,
    invoice_service_period,
    text,
)
from uniffy.infrastructure.database import open_session


async def recent_invoices(
    config: BillingConfig, organization_id: UUID, limit: int
) -> ListInvoicesResult:
    """Never stored; customer contact fields are left behind."""
    async with open_session() as session:
        account = await get_billing_account(session, organization_id)
        customer_id = account.stripe_customer_id if account is not None else None
    if customer_id is None:
        return {"invoices": []}
    async with stripe_client(config) as stripe:
        invoices = await stripe.list_invoices(customer_id, limit=limit)
    return {"invoices": [row for invoice in invoices if (row := _invoice_row(invoice))]}


def _invoice_row(invoice: Mapping[str, Any]) -> InvoiceRow | None:
    invoice_id = text(invoice.get("id"))
    currency = text(invoice.get("currency"))
    created = integer(invoice.get("created"))
    if invoice_id is None or currency is None or created is None:
        return None
    period_start, period_end = invoice_service_period(invoice)
    return {
        "id": invoice_id,
        "number": text(invoice.get("number")) or "",
        "status": text(invoice.get("status")) or "",
        "amount_due": integer(invoice.get("amount_due")) or 0,
        "currency": currency,
        "created": created,
        "period_start": period_start,
        "period_end": period_end,
        "hosted_invoice_url": https_link(invoice.get("hosted_invoice_url")),
        "invoice_pdf": https_link(invoice.get("invoice_pdf")),
    }
