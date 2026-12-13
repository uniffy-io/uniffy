"""Every live organization's billing standing as the operator list shows it, computed in SQL."""

from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import ColumnElement, Row, Select, and_, case, func, null, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from uniffy.core.models.billing import (
    BillingAccount,
    BillingCustomPrice,
    BillingPlan,
    BillingPlanTerms,
)
from uniffy.core.models.files.storage_quota import StorageQuota
from uniffy.core.models.login.organization import Organization
from uniffy.domains.billing.entitlements import ENDED_OR_NONE_STATUSES
from uniffy.domains.billing.overview import AccountState, account_state
from uniffy.domains.billing.terms import TermsBook, load_terms_book
from uniffy.domains.files.quota.caps import org_used_bytes
from uniffy.domains.organizations.caps import active_member_count


@dataclass(frozen=True, slots=True)
class CustomPrice:
    plan: BillingPlan
    # Per seat per month in minor units.
    unit_amount: int
    created_at: datetime


@dataclass(frozen=True, slots=True)
class PlatformBillingRow:
    organization_id: UUID
    name: str
    slug: str
    account: AccountState
    active_members: int
    max_members: int | None
    storage_used_bytes: int
    storage_quota_bytes: int | None
    over_limit: bool
    custom_prices: tuple[CustomPrice, ...]
    price_behind: bool


def live_subscription() -> ColumnElement[bool]:
    return and_(
        BillingAccount.stripe_subscription_id.is_not(None),
        BillingAccount.status.not_in(ENDED_OR_NONE_STATUSES),
    )


def price_behind() -> ColumnElement[bool]:
    """A live subscription paying another price than its organization's: the custom price for
    its plan, else the plan's current list price. Unknown prices are never behind.
    """
    custom = (
        select(BillingCustomPrice.stripe_price_id)
        .where(
            BillingCustomPrice.organization_id == BillingAccount.organization_id,
            BillingCustomPrice.plan == BillingAccount.plan,
        )
        .correlate(BillingAccount)
        .scalar_subquery()
    )
    latest = aliased(BillingPlanTerms)
    listed = (
        select(latest.stripe_price_id)
        .where(latest.plan == BillingAccount.plan)
        .order_by(latest.version.desc())
        .limit(1)
        .correlate(BillingAccount)
        .scalar_subquery()
    )
    organization_price = func.coalesce(custom, listed)
    return and_(
        live_subscription(),
        BillingAccount.stripe_price_id.is_not(None),
        organization_price.is_not(None),
        BillingAccount.stripe_price_id != organization_price,
    )


def rows_query() -> tuple[Select[Any], ColumnElement[bool]]:
    """Live organizations with their billing row, usage and an over-limit flag."""
    active_members = active_member_count(Organization.id)
    storage_used = org_used_bytes(Organization.id)
    # An unenforced quota is no cap.
    storage_quota = case(
        (StorageQuota.enforce.is_(True), StorageQuota.org_quota_bytes), else_=null()
    )
    over_limit = or_(
        and_(Organization.max_members.is_not(None), active_members > Organization.max_members),
        and_(storage_quota.is_not(None), storage_used > storage_quota),
    )
    query = (
        select(
            Organization.id,
            Organization.name,
            Organization.slug,
            Organization.created_at,
            Organization.max_members,
            BillingAccount,
            active_members.label("active_members"),
            storage_used.label("storage_used_bytes"),
            storage_quota.label("storage_quota_bytes"),
            over_limit.label("over_limit"),
            price_behind().label("price_behind"),
        )
        .select_from(Organization)
        .outerjoin(BillingAccount, BillingAccount.organization_id == Organization.id)
        .outerjoin(StorageQuota, StorageQuota.organization_id == Organization.id)
        .where(Organization.deleted_at.is_(None))
        .execution_options(populate_existing=True)
    )
    return query, over_limit


async def to_rows(
    session: AsyncSession, rows: Sequence[Row[Any]], now: datetime, book: TermsBook | None = None
) -> list[PlatformBillingRow]:
    """One terms query and one custom price query for the whole page; a caller holding the
    page's terms book passes it along.
    """
    accounts = [row.BillingAccount for row in rows]
    if book is None or not all(book.holds(account) for account in accounts if account):
        book = await load_terms_book(session, accounts)
    prices = await _custom_prices(session, [row.id for row in rows])
    return [
        PlatformBillingRow(
            organization_id=row.id,
            name=row.name,
            slug=row.slug,
            account=account_state(book, row.BillingAccount, now),
            active_members=int(row.active_members),
            max_members=row.max_members,
            storage_used_bytes=int(row.storage_used_bytes),
            storage_quota_bytes=row.storage_quota_bytes,
            over_limit=bool(row.over_limit),
            custom_prices=tuple(prices.get(row.id, ())),
            price_behind=bool(row.price_behind),
        )
        for row in rows
    ]


async def _custom_prices(
    session: AsyncSession, organization_ids: list[UUID]
) -> dict[UUID, list[CustomPrice]]:
    if not organization_ids:
        return {}
    rows = await session.scalars(
        select(BillingCustomPrice)
        .where(BillingCustomPrice.organization_id.in_(organization_ids))
        .order_by(BillingCustomPrice.plan)
    )
    prices: dict[UUID, list[CustomPrice]] = defaultdict(list)
    for row in rows:
        prices[row.organization_id].append(
            CustomPrice(plan=row.plan, unit_amount=row.unit_amount, created_at=row.created_at)
        )
    return prices
