"""In-memory stand-ins for the database session and the Stripe client in billing job tests."""

from collections.abc import AsyncGenerator, Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from dataclasses import replace
from typing import Any, Self
from unittest.mock import AsyncMock, MagicMock

from uniffy.core.models.billing import BillingPlan
from uniffy.core.types import generate_id
from uniffy.domains.billing.catalog import BILLING_CATALOG
from uniffy.domains.billing.config import DEFAULT_FREE_ORGS_PER_USER, BillingConfig, BillingTaxMode
from uniffy.domains.billing.prices import OrganizationPrice
from uniffy.domains.billing.terms import TermsVersion
from uniffy.tests.billing_settings import TEST_API_KEY, TEST_WEBHOOK_SECRET

TEAM_PRICE = OrganizationPrice(
    plan=BillingPlan.TEAM,
    price_id="price_team",
    unit_amount=700,
    currency="eur",
    custom=False,
)
BUSINESS_PRICE = OrganizationPrice(
    plan=BillingPlan.BUSINESS,
    price_id="price_business",
    unit_amount=1500,
    currency="eur",
    custom=False,
)
PRICES = {BillingPlan.TEAM: TEAM_PRICE, BillingPlan.BUSINESS: BUSINESS_PRICE}


def billing_config(tax_mode: BillingTaxMode = BillingTaxMode.NONE) -> BillingConfig:
    return BillingConfig(
        api_key=TEST_API_KEY,
        webhook_secret=TEST_WEBHOOK_SECRET,
        tax_mode=tax_mode,
        portal_configuration_id=None,
        free_orgs_per_user=DEFAULT_FREE_ORGS_PER_USER,
    )


class FakeStripe:
    """Every StripeClient call the jobs make, as an AsyncMock the test scripts."""

    def __init__(self) -> None:
        self.create_customer = AsyncMock(return_value={"id": "cus_new"})
        self.update_customer = AsyncMock(return_value={"id": "cus_1"})
        self.create_checkout_session = AsyncMock()
        self.retrieve_checkout_session = AsyncMock()
        self.expire_checkout_session = AsyncMock(return_value={"status": "expired"})
        self.create_portal_session = AsyncMock()
        self.list_portal_configurations = AsyncMock(
            return_value=[
                {"id": "bpc_default", "metadata": {}},
                {"id": "bpc_marked", "metadata": {"uniffy_config": "billing_portal"}},
            ]
        )
        self.retrieve_subscription = AsyncMock()
        self.update_subscription = AsyncMock()
        self.cancel_subscription = AsyncMock()
        self.create_invoice_preview = AsyncMock()
        self.retrieve_invoice = AsyncMock()
        self.void_invoice = AsyncMock(return_value={"status": "void"})
        self.list_invoices = AsyncMock(return_value=[])
        self.list_prices = AsyncMock(return_value=[])
        self.create_price = AsyncMock(return_value={"id": "price_created"})

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(self, *exc: object) -> None:
        return None


def fake_session() -> MagicMock:
    session = MagicMock()
    session.commit = AsyncMock()
    session.rollback = AsyncMock()
    session.scalar = AsyncMock()
    session.scalars = AsyncMock()
    session.execute = AsyncMock()
    return session


def session_opener(session: Any) -> Callable[[], AbstractAsyncContextManager[Any]]:
    @asynccontextmanager
    async def open_session() -> AsyncGenerator[Any]:
        yield session

    return open_session


def terms_version(
    plan: BillingPlan, version: int, *, price_id: str | None = None, **changes: Any
) -> TermsVersion:
    """A stored version of a plan's shipped terms with `changes` applied."""
    return TermsVersion(
        plan=plan,
        id=generate_id(),
        version=version,
        terms=replace(BILLING_CATALOG.plan(plan).defaults, **changes),
        stripe_price_id=price_id,
    )
