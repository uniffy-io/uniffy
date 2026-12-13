"""The price an organization buys each paid plan at: its custom price, else the list price."""

from collections.abc import Iterable
from dataclasses import dataclass
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.billing import BillingCustomPrice, BillingPlan
from uniffy.domains.billing.catalog import BILLING_CATALOG
from uniffy.domains.billing.terms import TermsBook, load_terms_book


@dataclass(frozen=True, slots=True)
class OrganizationPrice:
    plan: BillingPlan
    price_id: str
    # Per seat per month in minor units.
    unit_amount: int
    currency: str
    # An operator set it for this organization; otherwise it is the list price.
    custom: bool


def organization_prices(
    book: TermsBook, custom: Iterable[BillingCustomPrice]
) -> dict[BillingPlan, OrganizationPrice]:
    """The list price is the current terms version's; a version still without its Stripe price
    leaves the plan unsold.
    """
    prices: dict[BillingPlan, OrganizationPrice] = {}
    for spec in BILLING_CATALOG.paid:
        current = book.current_terms(spec.plan)
        if current.stripe_price_id is None or current.terms.unit_amount is None:
            continue
        prices[spec.plan] = OrganizationPrice(
            plan=spec.plan,
            price_id=current.stripe_price_id,
            unit_amount=current.terms.unit_amount,
            currency=BILLING_CATALOG.currency,
            custom=False,
        )
    for row in custom:
        prices[row.plan] = OrganizationPrice(
            plan=row.plan,
            price_id=row.stripe_price_id,
            unit_amount=row.unit_amount,
            currency=BILLING_CATALOG.currency,
            custom=True,
        )
    return prices


async def load_organization_prices(
    session: AsyncSession, organization_id: UUID | None, book: TermsBook | None = None
) -> dict[BillingPlan, OrganizationPrice]:
    """Without an organization, the list prices. A caller holding a book passes it along."""
    if book is None:
        book = await load_terms_book(session)
    custom = await load_custom_prices(session, organization_id) if organization_id else []
    return organization_prices(book, custom)


async def load_custom_prices(
    session: AsyncSession, organization_id: UUID
) -> list[BillingCustomPrice]:
    rows = await session.scalars(
        select(BillingCustomPrice)
        .where(BillingCustomPrice.organization_id == organization_id)
        .execution_options(populate_existing=True)
    )
    return list(rows)


async def get_custom_price(
    session: AsyncSession, organization_id: UUID, plan: BillingPlan
) -> BillingCustomPrice | None:
    return await session.scalar(
        select(BillingCustomPrice)
        .where(
            BillingCustomPrice.organization_id == organization_id,
            BillingCustomPrice.plan == plan,
        )
        .execution_options(populate_existing=True)
    )
