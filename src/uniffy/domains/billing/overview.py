"""An organization's billing state as PostgreSQL holds it; nothing here calls Stripe."""

from dataclasses import dataclass
from datetime import datetime
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.billing import BillingAccount, BillingPlan, BillingStatus
from uniffy.core.models.login.organization import Organization
from uniffy.domains.billing.catalog import BILLING_CATALOG, PlanSpec, PlanTerms, SeatRange
from uniffy.domains.billing.entitlements import (
    ENDED_OR_NONE_STATUSES,
    PLAN_HOLDING_STATUSES,
    Entitlement,
    account_seat_range,
    comp_active,
    resolve_entitlement,
)
from uniffy.domains.billing.pending import PendingChange, stored_pending_change
from uniffy.domains.billing.prices import OrganizationPrice, load_organization_prices
from uniffy.domains.billing.special import SpecialTermsRecord, special_terms_record
from uniffy.domains.billing.terms import TermsBook
from uniffy.domains.files.quota.caps import read_org_storage
from uniffy.domains.organizations.caps import count_active_members, count_pending_invitations


@dataclass(frozen=True, slots=True)
class AccountState:
    entitlement: Entitlement
    plan: BillingPlan
    status: BillingStatus
    seats: int | None
    current_period_end: datetime | None
    cancel_at_period_end: bool
    # The comp fields are set only while the comp is in force.
    comp_plan: BillingPlan | None
    comp_seats: int | None
    comp_until: datetime | None
    comp_reason: str | None
    has_customer: bool
    # The plan of the live subscription, which a comp in force hides from the entitlement.
    subscription_plan: BillingPlan | None
    # What the live subscription pays per seat; None without one.
    unit_amount: int | None
    # Only while in force; the reason in it never reaches the tenant.
    special: SpecialTermsRecord | None
    terms_version: int | None
    comp_terms_version: int | None
    # An increase waiting for its payment, until it expires.
    pending: PendingChange | None = None


@dataclass(frozen=True, slots=True)
class PlanOffer:
    spec: PlanSpec
    # The plan's current terms.
    terms: PlanTerms
    # This organization's seat range on the plan; None on a plan not sold per seat.
    seat_range: SeatRange | None
    price: OrganizationPrice | None

    @property
    def available(self) -> bool:
        return self.spec.self_serve and self.price is not None


@dataclass(frozen=True, slots=True)
class BillingUsage:
    active_members: int
    pending_invitations: int
    max_members: int | None
    storage_used_bytes: int
    storage_quota_bytes: int | None


@dataclass(frozen=True, slots=True)
class BillingOverview:
    account: AccountState
    offers: tuple[PlanOffer, ...]
    usage: BillingUsage
    can_manage: bool


def account_state(book: TermsBook, account: BillingAccount | None, now: datetime) -> AccountState:
    entitlement = resolve_entitlement(book, account, now)
    if account is None:
        return AccountState(
            entitlement=entitlement,
            plan=BillingPlan.FREE,
            status=BillingStatus.NONE,
            seats=None,
            current_period_end=None,
            cancel_at_period_end=False,
            comp_plan=None,
            comp_seats=None,
            comp_until=None,
            comp_reason=None,
            has_customer=False,
            subscription_plan=None,
            unit_amount=None,
            special=None,
            terms_version=None,
            comp_terms_version=None,
        )
    comp = comp_active(account, now)
    live = has_subscription(account)
    return AccountState(
        entitlement=entitlement,
        plan=account.plan,
        status=account.status,
        seats=account.seats,
        current_period_end=account.current_period_end,
        cancel_at_period_end=account.cancel_at_period_end,
        comp_plan=account.comp_plan if comp else None,
        comp_seats=account.comp_seats if comp else None,
        comp_until=account.comp_until if comp else None,
        comp_reason=account.comp_reason if comp else None,
        has_customer=account.stripe_customer_id is not None,
        subscription_plan=account.plan if live else None,
        unit_amount=account.unit_amount if live else None,
        special=special_terms_record(account, now),
        terms_version=book.version_number(account.terms_id),
        comp_terms_version=book.version_number(account.comp_terms_id) if comp else None,
        pending=stored_pending_change(account, now) if live else None,
    )


def checkout_open(account: BillingAccount, now: datetime) -> bool:
    return (
        account.pending_checkout_session_id is not None
        and account.pending_checkout_expires_at is not None
        and account.pending_checkout_expires_at > now
    )


def has_subscription(account: BillingAccount | None) -> bool:
    """Any subscription Stripe still holds, paid up or not; a second checkout would double bill."""
    return (
        account is not None
        and account.stripe_subscription_id is not None
        and account.status not in ENDED_OR_NONE_STATUSES
    )


def holds_plan(account: BillingAccount | None) -> bool:
    """A subscription the owner may change, cancel or resume from the billing page."""
    return (
        account is not None
        and account.stripe_subscription_id is not None
        and account.status in PLAN_HOLDING_STATUSES
    )


async def load_plan_offers(
    session: AsyncSession,
    book: TermsBook,
    account: BillingAccount | None,
    now: datetime,
    *,
    organization_id: UUID | None,
) -> tuple[PlanOffer, ...]:
    """Without an organization, every plan at its current terms and list price."""
    prices = await load_organization_prices(session, organization_id, book)
    return tuple(
        PlanOffer(
            spec=spec,
            terms=book.current_terms(spec.plan).terms,
            seat_range=account_seat_range(book, account, spec.plan, now),
            price=prices.get(spec.plan),
        )
        for spec in BILLING_CATALOG.plans
    )


async def load_usage(session: AsyncSession, organization_id: UUID) -> BillingUsage:
    max_members = await session.scalar(
        select(Organization.max_members).where(Organization.id == organization_id)
    )
    storage = await read_org_storage(session, organization_id)
    return BillingUsage(
        active_members=await count_active_members(session, organization_id),
        pending_invitations=await count_pending_invitations(session, organization_id),
        max_members=max_members,
        storage_used_bytes=storage.used_bytes,
        storage_quota_bytes=storage.quota_bytes,
    )
