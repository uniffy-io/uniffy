"""Stored plan terms versions: the shipped seed, and the per operation book readers resolve from."""

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import Select, func, or_, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from uniffy.core.models.billing import BillingAccount, BillingPlan, BillingPlanTerms
from uniffy.core.types import generate_id
from uniffy.domains.billing.catalog import BILLING_CATALOG, PlanTerms
from uniffy.domains.billing.config import billing_enabled
from uniffy.infrastructure.database import open_session

SHIPPED_TERMS_NOTE = "Shipped default"


@dataclass(frozen=True, slots=True)
class TermsVersion:
    plan: BillingPlan
    # None only for the shipped default of a plan with no stored version yet.
    id: UUID | None
    version: int
    terms: PlanTerms
    stripe_price_id: str | None


@dataclass(frozen=True, slots=True)
class TermsBook:
    """Every plan's current terms plus each loaded pin and every later version of its plan."""

    current: Mapping[BillingPlan, TermsVersion]
    versions: Mapping[UUID, TermsVersion]

    def current_terms(self, plan: BillingPlan) -> TermsVersion:
        return self.current[plan]

    def pinned(self, terms_id: UUID | None, plan: BillingPlan) -> TermsVersion:
        """A missing pin, or one of another plan, reads as the plan's current terms."""
        version = self.versions.get(terms_id) if terms_id is not None else None
        if version is None or version.plan != plan:
            return self.current[plan]
        return version

    def since_pin(self, terms_id: UUID | None, plan: BillingPlan) -> tuple[TermsVersion, ...]:
        """The pinned version up to the current one, oldest first; the current alone when the
        pin is missing or names another plan.
        """
        start = self.pinned(terms_id, plan)
        later = sorted(
            (
                version
                for version in self.versions.values()
                if version.plan == plan and version.version > start.version
            ),
            key=lambda version: version.version,
        )
        return (start, *later)

    def version_number(self, terms_id: UUID | None) -> int | None:
        version = self.versions.get(terms_id) if terms_id is not None else None
        return version.version if version is not None else None

    def holds(self, account: BillingAccount) -> bool:
        """A pin missing from the book would read as the current terms."""
        return all(pin in self.versions for pin in account_pins((account,)))


def account_pins(accounts: Iterable[BillingAccount | None]) -> set[UUID]:
    pins: set[UUID] = set()
    for account in accounts:
        if account is None:
            continue
        pins.update(pin for pin in (account.terms_id, account.comp_terms_id) if pin is not None)
    return pins


async def load_terms_book(
    session: AsyncSession, accounts: Iterable[BillingAccount | None] = ()
) -> TermsBook:
    """One query; a plan with no stored version reads its shipped default."""
    return await load_pinned_terms_book(session, account_pins(accounts))


async def load_pinned_terms_book(session: AsyncSession, pins: set[UUID]) -> TermsBook:
    return build_terms_book(await stored_terms_versions(session, pins))


async def load_account_terms(session: AsyncSession, account: BillingAccount | None) -> TermsBook:
    return await load_terms_book(session, (account,))


async def stored_terms_versions(session: AsyncSession, pins: set[UUID]) -> list[TermsVersion]:
    """Every plan's newest stored version plus each pinned one and every later version of its
    plan.
    """
    rows = (await session.scalars(_current_or_since_pins(pins))).all()
    return [to_terms_version(row) for row in rows]


def build_terms_book(versions: Iterable[TermsVersion]) -> TermsBook:
    by_id = {version.id: version for version in versions if version.id is not None}
    current = {spec.plan: shipped_version(spec.plan) for spec in BILLING_CATALOG.plans}
    for version in by_id.values():
        if version.version >= current[version.plan].version:
            current[version.plan] = version
    return TermsBook(current=current, versions=by_id)


def shipped_version(plan: BillingPlan) -> TermsVersion:
    return TermsVersion(
        plan=plan,
        id=None,
        version=1,
        terms=BILLING_CATALOG.plan(plan).defaults,
        stripe_price_id=None,
    )


def to_terms_version(row: BillingPlanTerms) -> TermsVersion:
    return TermsVersion(
        plan=row.plan,
        id=row.id,
        version=row.version,
        terms=PlanTerms(
            unit_amount=row.unit_amount,
            min_seats=row.min_seats,
            max_seats=row.max_seats,
            member_cap=row.member_cap,
            storage_gib=row.storage_gib,
            storage_per_seat=row.storage_per_seat,
        ),
        stripe_price_id=row.stripe_price_id,
    )


async def ensure_plan_terms() -> None:
    """Runs at backend start and from the provisioning script; with billing off it writes
    nothing.
    """
    if not billing_enabled():
        return
    async with open_session() as session:
        await stage_default_plan_terms(session)
        await session.commit()


async def stage_default_plan_terms(session: AsyncSession) -> None:
    """Version 1 from plans.json for every plan with no stored version; never commits."""
    now = datetime.now(UTC)
    await session.execute(
        pg_insert(BillingPlanTerms)
        .values([
            {
                "id": generate_id(),
                "plan": spec.plan,
                "version": 1,
                "unit_amount": spec.defaults.unit_amount,
                "min_seats": spec.defaults.min_seats,
                "max_seats": spec.defaults.max_seats,
                "member_cap": spec.defaults.member_cap,
                "storage_gib": spec.defaults.storage_gib,
                "storage_per_seat": spec.defaults.storage_per_seat,
                "note": SHIPPED_TERMS_NOTE,
                "created_at": now,
                # Every organization's caps were written from these terms already.
                "caps_reapplied_at": now,
            }
            for spec in BILLING_CATALOG.plans
        ])
        .on_conflict_do_nothing(index_elements=["plan", "version"])
    )


async def stage_terms_price_id(
    session: AsyncSession, plan: BillingPlan, *, price_id: str, unit_amount: int
) -> bool:
    """Records the Stripe price of the plan's current version when it has none yet and the
    amounts agree; never commits. A price another version holds is left alone.
    """
    latest = aliased(BillingPlanTerms)
    holder = aliased(BillingPlanTerms)
    result = await session.execute(
        update(BillingPlanTerms)
        .where(
            BillingPlanTerms.plan == plan,
            BillingPlanTerms.stripe_price_id.is_(None),
            BillingPlanTerms.unit_amount == unit_amount,
            BillingPlanTerms.version
            == select(func.max(latest.version)).where(latest.plan == plan).scalar_subquery(),
            ~select(holder.id).where(holder.stripe_price_id == price_id).exists(),
        )
        .values(stripe_price_id=price_id)
        .returning(BillingPlanTerms.id)
        .execution_options(synchronize_session=False)
    )
    return result.first() is not None


def _current_or_since_pins(pins: set[UUID]) -> Select[tuple[BillingPlanTerms]]:
    latest = aliased(BillingPlanTerms)
    newest = (
        select(func.max(latest.version))
        .where(latest.plan == BillingPlanTerms.plan)
        .correlate(BillingPlanTerms)
        .scalar_subquery()
    )
    condition = BillingPlanTerms.version == newest
    if pins:
        pinned = aliased(BillingPlanTerms)
        at_or_after_a_pin = (
            select(pinned.id)
            .where(
                pinned.id.in_(pins),
                pinned.plan == BillingPlanTerms.plan,
                pinned.version <= BillingPlanTerms.version,
            )
            .correlate(BillingPlanTerms)
            .exists()
        )
        condition = or_(condition, at_or_after_a_pin)
    return select(BillingPlanTerms).where(condition)
