"""The invoice list reads Stripe live, drops customer details and keeps only https links."""

from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from uniffy.core.models.billing import BillingAccount, BillingPlan, BillingStatus
from uniffy.core.types import generate_id
from uniffy.domains.billing.jobs import invoices
from uniffy.domains.billing.stripe.objects import https_link
from uniffy.tests.unit.billing.fakes import (
    FakeStripe,
    billing_config,
    fake_session,
    session_opener,
)

_MODULE = "uniffy.domains.billing.jobs.invoices"
ORG_ID = generate_id()
CREATED = 1_800_000_000
MONTH_LATER = CREATED + 30 * 86400


@dataclass
class Harness:
    stripe: FakeStripe
    account_read: AsyncMock
    client: MagicMock

    async def list(self) -> list[dict[str, Any]]:
        answer = await invoices.recent_invoices(billing_config(), ORG_ID, 12)
        return list(answer["invoices"])


@pytest.fixture
def harness() -> Iterator[Harness]:
    stripe = FakeStripe()
    account = BillingAccount(
        organization_id=ORG_ID,
        stripe_customer_id="cus_1",
        stripe_subscription_id="sub_1",
        plan=BillingPlan.TEAM,
        status=BillingStatus.ACTIVE,
        seats=5,
    )
    with (
        patch(f"{_MODULE}.open_session", session_opener(fake_session())),
        patch(f"{_MODULE}.stripe_client", MagicMock(return_value=stripe)) as client,
        patch(f"{_MODULE}.get_billing_account", AsyncMock(return_value=account)) as read,
    ):
        yield Harness(stripe, read, client)


async def test_invoices_drop_customer_details_and_unsafe_links(harness: Harness) -> None:
    harness.stripe.list_invoices.return_value = [
        {
            "id": "in_1",
            "number": "A-0001",
            "status": "paid",
            "amount_due": 3500,
            "amount_paid": 3500,
            "currency": "eur",
            "created": CREATED,
            "customer_email": "owner@customer.example",
            "customer_address": {"line1": "Main street 1"},
            "hosted_invoice_url": "https://invoice.stripe.com/i/1",
            "invoice_pdf": "http://insecure.example/1.pdf",
        },
        {"id": "in_broken"},
    ]

    assert await harness.list() == [
        {
            "id": "in_1",
            "number": "A-0001",
            "status": "paid",
            "amount_due": 3500,
            "currency": "eur",
            "created": CREATED,
            "period_start": None,
            "period_end": None,
            "hosted_invoice_url": "https://invoice.stripe.com/i/1",
            "invoice_pdf": None,
        }
    ]
    assert harness.stripe.list_invoices.await_args.args == ("cus_1",)


async def test_the_period_is_what_the_lines_bill_for(harness: Harness) -> None:
    base = {"number": "A-1", "status": "paid", "currency": "eur", "created": CREATED}
    harness.stripe.list_invoices.return_value = [
        # A first invoice: Stripe's own period is the instant it was cut.
        {
            **base,
            "id": "in_first",
            "period_start": CREATED,
            "period_end": CREATED,
            "lines": {"data": [{"amount": 2100, "period": {"start": CREATED, "end": MONTH_LATER}}]},
        },
        # A renewal carrying last period's proration beside the period it bills.
        {
            **base,
            "id": "in_renewal",
            "period_start": CREATED - 30 * 86400,
            "period_end": CREATED,
            "lines": {
                "data": [
                    {
                        "amount": 700,
                        "proration": True,
                        "period": {"start": CREATED - 86400, "end": CREATED},
                    },
                    {"amount": 3500, "period": {"start": CREATED, "end": MONTH_LATER}},
                ]
            },
        },
        # Nothing to read the period from: Stripe's own fields stand.
        {**base, "id": "in_bare", "period_start": CREATED - 5, "period_end": CREATED},
    ]

    assert [(row["period_start"], row["period_end"]) for row in await harness.list()] == [
        (CREATED, MONTH_LATER),
        (CREATED, MONTH_LATER),
        (CREATED - 5, CREATED),
    ]


async def test_no_customer_lists_nothing_without_a_client(harness: Harness) -> None:
    harness.account_read.return_value = None

    assert await harness.list() == []
    harness.client.assert_not_called()


@pytest.mark.parametrize(
    ("value", "link"),
    [
        ("https://invoice.stripe.com/i/1", "https://invoice.stripe.com/i/1"),
        ("http://invoice.stripe.com/i/1", None),
        ("javascript:alert(1)", None),
        ("", None),
        (None, None),
        (42, None),
    ],
)
def test_only_an_https_link_reaches_the_browser(value: Any, link: str | None) -> None:
    assert https_link(value) == link
