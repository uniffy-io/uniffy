"""The plan an organization's billing state entitles it to, and the generic caps that follow."""

from dataclasses import dataclass, replace
from datetime import UTC, datetime
from enum import StrEnum
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.billing import BillingAccount, BillingPlan, BillingStatus
from uniffy.core.models.files.storage_quota import StorageQuota
from uniffy.core.models.login.organization import Organization
from uniffy.domains.billing.accounts import (
    get_billing_account,
    lock_billing_account,
    stage_billing_account,
)
from uniffy.domains.billing.catalog import BILLING_CATALOG, GIB, SeatRange
from uniffy.domains.billing.config import billing_enabled, require_billing_config
from uniffy.domains.billing.errors import BillingCapsManagedError, BillingStorageQuotaLockedError
from uniffy.domains.billing.org_creations import stage_org_creation_upgraded
from uniffy.domains.billing.special import SpecialTerms, special_terms
from uniffy.domains.billing.terms import TermsBook, load_account_terms
from uniffy.domains.files.quota.caps import stage_org_storage_cap
from uniffy.domains.organizations.caps import stage_organization_caps

# Past due keeps the plan while Stripe retries the payment.
PLAN_HOLDING_STATUSES = frozenset({
    BillingStatus.ACTIVE,
    BillingStatus.TRIALING,
    BillingStatus.PAST_DUE,
})
# Stripe bills nothing more for a subscription in these states.
ENDED_STATUSES = frozenset({BillingStatus.CANCELED, BillingStatus.INCOMPLETE_EXPIRED})
# Where never having had a subscription counts the same as an ended one.
ENDED_OR_NONE_STATUSES = ENDED_STATUSES | {BillingStatus.NONE}


class EntitlementSource(StrEnum):
    COMP = "comp"
    SUBSCRIPTION = "subscription"
    # Both in force: each cap takes the larger of the two.
    COMP_AND_SUBSCRIPTION = "comp_and_subscription"
    FREE = "free"


@dataclass(frozen=True, slots=True)
class Entitlement:
    plan: BillingPlan
    # None on a plan not sold per seat.
    seats: int | None
    source: EntitlementSource
    max_members: int
    storage_quota_bytes: int

    @property
    def plan_id(self) -> str:
        return BILLING_CATALOG.plan(self.plan).id

    def same_caps(self, other: Entitlement) -> bool:
        """The source alone writes nothing to the organization."""
        return (self.plan, self.max_members, self.storage_quota_bytes) == (
            other.plan,
            other.max_members,
            other.storage_quota_bytes,
        )


def comp_active(account: BillingAccount, now: datetime) -> bool:
    return account.comp_plan is not None and (account.comp_until is None or account.comp_until > now)


def subscription_plan(account: BillingAccount | None) -> BillingPlan:
    """The plan the subscription side holds; Free while no subscription holds a paid plan."""
    if account is None or account.status not in PLAN_HOLDING_STATUSES:
        return BillingPlan.FREE
    return account.plan


def resolve_entitlement(
    book: TermsBook, account: BillingAccount | None, now: datetime
) -> Entitlement:
    """A comp and a subscription that holds its plan combine, so paying never lowers what the
    comp gives; either alone applies as is, and Free covers neither. Neither ever gives less
    than the organization's Free terms would. Special extras add on top.
    """
    special = special_terms(account, now)
    # A subscription pin names a paid version, which Free reads as its current terms.
    free = entitlement_for(
        book,
        BillingPlan.FREE,
        None,
        EntitlementSource.FREE,
        pin=account.terms_id if account is not None else None,
    )
    comp = None
    paid = None
    if account is not None:
        if account.comp_plan is not None and comp_active(account, now):
            comp = entitlement_for(
                book,
                account.comp_plan,
                account.comp_seats,
                EntitlementSource.COMP,
                pin=account.comp_terms_id,
                special=special,
            )
        held = subscription_plan(account)
        if held is not BillingPlan.FREE:
            paid = entitlement_for(
                book,
                held,
                account.seats,
                EntitlementSource.SUBSCRIPTION,
                pin=account.terms_id,
                special=special,
            )
    held = _combine(comp, paid) if comp is not None and paid is not None else comp or paid
    base = _at_least(held, free) if held is not None else free
    return _with_extras(base, special)


def entitlement_for(
    book: TermsBook,
    plan: BillingPlan,
    seats: int | None,
    source: EntitlementSource,
    *,
    pin: UUID | None = None,
    special: SpecialTerms | None = None,
) -> Entitlement:
    """Each cap is the largest under any version from the pinned one up to the current one,
    each version billing at least its own minimum, or the special one when set: a raise
    reaches everyone on the plan and stays through a later cut, and a cut, a lower minimum
    included, reaches only organizations pinned to it.
    """
    floor = special.seat_range.min_seats if special and special.seat_range else None
    versions = [version.terms for version in book.since_pin(pin, plan)]
    billed = [count for terms in versions if (count := terms.billed_seats(seats, floor)) is not None]
    caps = [terms.caps(seats, floor) for terms in versions]
    return Entitlement(
        plan=plan,
        seats=max(billed, default=None),
        source=source,
        max_members=max(members for members, _ in caps),
        storage_quota_bytes=max(storage for _, storage in caps),
    )


def plan_seat_range(
    book: TermsBook,
    plan: BillingPlan,
    *,
    pin: UUID | None = None,
    special: SpecialTerms | None = None,
) -> SeatRange | None:
    """A special seat range replaces the plan's; otherwise the lowest minimum to the highest
    maximum of every version from the pin up to the current one. None on a plan not sold per
    seat.
    """
    if book.current_terms(plan).terms.seat_range is None:
        return None
    if special is not None and special.seat_range is not None:
        return special.seat_range
    ranges = [
        version.terms.seat_range
        for version in book.since_pin(pin, plan)
        if version.terms.seat_range is not None
    ]
    return SeatRange(
        min(seats.min_seats for seats in ranges), max(seats.max_seats for seats in ranges)
    )


def account_seat_range(
    book: TermsBook, account: BillingAccount | None, plan: BillingPlan, now: datetime
) -> SeatRange | None:
    """The seats this organization may buy on a plan: the subscription's pin counts only for
    the plan it holds, which `TermsBook.pinned` already enforces.
    """
    return plan_seat_range(
        book,
        plan,
        pin=account.terms_id if account is not None else None,
        special=special_terms(account, now),
    )


def _combine(comp: Entitlement, paid: Entitlement) -> Entitlement:
    """Per cap the larger of the two, under the label of the higher plan."""
    return Entitlement(
        plan=max(comp.plan, paid.plan, key=BILLING_CATALOG.rank),
        seats=max(comp.seats or 0, paid.seats or 0),
        source=EntitlementSource.COMP_AND_SUBSCRIPTION,
        max_members=max(comp.max_members, paid.max_members),
        storage_quota_bytes=max(comp.storage_quota_bytes, paid.storage_quota_bytes),
    )


def _at_least(entitlement: Entitlement, floor: Entitlement) -> Entitlement:
    """A special seat range below the plan's minimum must never leave a paying organization
    with less than Free gives.
    """
    return replace(
        entitlement,
        max_members=max(entitlement.max_members, floor.max_members),
        storage_quota_bytes=max(entitlement.storage_quota_bytes, floor.storage_quota_bytes),
    )


def _with_extras(entitlement: Entitlement, special: SpecialTerms | None) -> Entitlement:
    if special is None:
        return entitlement
    return replace(
        entitlement,
        max_members=entitlement.max_members + (special.extra_members or 0),
        storage_quota_bytes=entitlement.storage_quota_bytes + (special.extra_storage_gib or 0) * GIB,
    )


async def account_entitlement(
    session: AsyncSession, account: BillingAccount | None, now: datetime
) -> Entitlement:
    return resolve_entitlement(await load_account_terms(session, account), account, now)


async def stage_billing_caps(
    session: AsyncSession, account: BillingAccount, entitlement: Entitlement
) -> None:
    """Writes the caps and records them as applied; never commits. An enforced quota below the
    cap applied last is the admin's and stays, clamped to the new cap, and a paid or comp plan
    frees the creator's Free organization slot for good.
    """
    require_billing_config()
    await stage_organization_caps(
        session,
        account.organization_id,
        plan=entitlement.plan_id,
        max_members=entitlement.max_members,
    )
    if entitlement.source is not EntitlementSource.FREE:
        await stage_org_creation_upgraded(session, account.organization_id)
    await stage_org_storage_cap(
        session,
        account.organization_id,
        entitlement.storage_quota_bytes,
        previous_cap_bytes=account.applied_storage_quota_bytes,
    )
    account.applied_max_members = entitlement.max_members
    account.applied_storage_quota_bytes = entitlement.storage_quota_bytes


async def stage_new_organization_caps(session: AsyncSession, organization: Organization) -> None:
    """The billing row, pinned to the current Free terms, and Free caps for an organization
    created while billing is on; nothing otherwise.
    """
    if not billing_enabled():
        return
    account = await stage_billing_account(session, organization.id)
    await stage_billing_caps(
        session, account, await account_entitlement(session, account, datetime.now(UTC))
    )


def require_caps_not_billing_managed() -> None:
    """With billing on, an operator edit of the plan label or member cap would drift from the
    plan the organization pays for; a comp or special terms are the sanctioned overrides.
    """
    if billing_enabled():
        raise BillingCapsManagedError()


async def lock_plan_storage_cap(session: AsyncSession, organization_id: UUID) -> int | None:
    """The plan's ceiling on the org storage quota; None while the admin owns it fully.

    Holds the billing row FOR SHARE until the caller commits, so a plan change waits instead
    of landing between the check and the quota write. Take it before the quota row lock.
    """
    if not billing_enabled():
        return None
    account = await lock_billing_account(session, organization_id, shared=True)
    return (await account_entitlement(session, account, datetime.now(UTC))).storage_quota_bytes


def require_storage_quota_within_plan(
    plan_cap_bytes: int | None, *, org_quota_bytes: int | None, enforce: bool
) -> None:
    """An org admin may lower the plan's storage cap but never raise, clear or unenforce it."""
    if plan_cap_bytes is None:
        return
    if not storage_quota_within_cap(
        plan_cap_bytes, org_quota_bytes=org_quota_bytes, enforce=enforce
    ):
        raise BillingStorageQuotaLockedError()


async def plan_storage_quota_bytes(session: AsyncSession, organization_id: UUID) -> int | None:
    """The ceiling the plan puts on the org storage quota; None while the admin owns it fully."""
    if not billing_enabled():
        return None
    account = await get_billing_account(session, organization_id)
    return (await account_entitlement(session, account, datetime.now(UTC))).storage_quota_bytes


def storage_quota_within_cap(cap_bytes: int, *, org_quota_bytes: int | None, enforce: bool) -> bool:
    """An enforced quota at or below the cap; None means unlimited."""
    if not enforce or org_quota_bytes is None:
        return False
    return org_quota_bytes <= cap_bytes


def applied_caps_match(account: BillingAccount | None, entitlement: Entitlement) -> bool:
    """Unknown applied caps never match, so the next write records them."""
    return account is not None and (
        account.applied_max_members,
        account.applied_storage_quota_bytes,
    ) == (entitlement.max_members, entitlement.storage_quota_bytes)


def caps_match(
    entitlement: Entitlement,
    *,
    plan: str,
    max_members: int | None,
    org_quota_bytes: int | None,
    enforce: bool,
) -> bool:
    """An enforced quota below the storage cap is the admin's own, so it matches too."""
    return (
        plan == entitlement.plan_id
        and max_members == entitlement.max_members
        and storage_quota_within_cap(
            entitlement.storage_quota_bytes, org_quota_bytes=org_quota_bytes, enforce=enforce
        )
    )


async def caps_in_line(
    session: AsyncSession, account: BillingAccount, entitlement: Entitlement
) -> bool:
    """New terms move the entitlement with no Stripe change, so comparing entitlements alone
    would leave caps written under older terms in place.
    """
    if not applied_caps_match(account, entitlement):
        return False
    row = (
        await session.execute(
            select(
                Organization.plan,
                Organization.max_members,
                StorageQuota.org_quota_bytes,
                StorageQuota.enforce,
            )
            .select_from(Organization)
            .outerjoin(StorageQuota, StorageQuota.organization_id == Organization.id)
            .where(Organization.id == account.organization_id)
        )
    ).one_or_none()
    if row is None:
        # An organization that is gone has no caps left to write.
        return True
    return caps_match(
        entitlement,
        plan=row.plan,
        max_members=row.max_members,
        org_quota_bytes=row.org_quota_bytes,
        enforce=bool(row.enforce),
    )
