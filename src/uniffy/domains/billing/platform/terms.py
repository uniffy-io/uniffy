"""Plan terms an operator reads and publishes; each publish is a new immutable version."""

from collections.abc import Awaitable, Callable, Iterable
from dataclasses import dataclass
from datetime import UTC, datetime
from enum import StrEnum
from typing import Any
from uuid import UUID

from sqlalchemy import Subquery, func, literal, or_, select, union, union_all
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.audit import write_audit_event
from uniffy.core.audit.actions import Action
from uniffy.core.auth.identity import require_system_admin
from uniffy.core.errors import ConflictError, ValidationError
from uniffy.core.models.audit.event import AuditResourceType
from uniffy.core.models.billing import BillingAccount, BillingPlan, BillingPlanTerms
from uniffy.core.models.login.organization import Organization
from uniffy.core.models.login.user import User
from uniffy.domains.billing.audit import require_operator_note
from uniffy.domains.billing.budgets import OPERATOR_PUBLISH_BUDGET, spend_call_budget
from uniffy.domains.billing.catalog import (
    BILLING_CATALOG,
    PlanSpec,
    PlanTerms,
    PlanTermsError,
    plan_below_free,
    raises_a_cap,
    validate_plan_terms,
)
from uniffy.domains.billing.config import require_billing_config
from uniffy.domains.billing.errors import BillingTermsBelowFreeError
from uniffy.domains.billing.jobs.reapply import queue_caps_reapply
from uniffy.domains.billing.platform.rows import price_behind
from uniffy.domains.billing.terms import (
    TermsBook,
    TermsVersion,
    load_terms_book,
    shipped_version,
    stage_default_plan_terms,
    to_terms_version,
)

MAX_HISTORY = 100

# Given the plan, the new version number and the per seat amount, creates the Stripe price that
# version sells at and returns its id. It runs before anything is stored, so a refusal saves
# nothing.
TermsPriceCreator = Callable[[BillingPlan, int, int], Awaitable[str]]


class _Count(StrEnum):
    PINNED_OLDER = "pinned_older"
    PRICE_BEHIND = "price_behind"


@dataclass(frozen=True, slots=True)
class TermsEntry:
    version: TermsVersion
    note: str
    created_by: str | None
    # None for a shipped default that was never stored.
    created_at: datetime | None


@dataclass(frozen=True, slots=True)
class PlanTermsSummary:
    spec: PlanSpec
    current: TermsEntry
    # Newest first, current included.
    history: tuple[TermsEntry, ...]
    pinned_older_count: int
    price_behind_count: int


class PlatformTermsOperations:
    def __init__(self, session: AsyncSession, create_terms_price: TermsPriceCreator) -> None:
        self._session = session
        self._create_terms_price = create_terms_price

    async def list_plan_terms(self, *, actor_user_id: UUID) -> tuple[PlanTermsSummary, ...]:
        require_billing_config()
        await require_system_admin(self._session, actor_user_id)
        return await self._summaries(BILLING_CATALOG.plans)

    async def publish(
        self, *, actor_user_id: UUID, plan: BillingPlan | None, terms: PlanTerms | None, note: str
    ) -> PlanTermsSummary:
        """A paid version gets its Stripe price before anything is stored. Only a version that
        raises a cap, or follows one whose sweep has not finished, queues the caps sweep once it
        commits; any other is stored as swept.
        """
        require_billing_config()
        await require_system_admin(self._session, actor_user_id)
        clean_note = require_operator_note("note", note)
        spec = _plan_spec(plan)
        if terms is None:
            raise ValidationError("terms", "Enter the plan terms.")
        _require_valid(spec, terms)
        await spend_call_budget(OPERATOR_PUBLISH_BUDGET, user_id=actor_user_id)
        book = await load_terms_book(self._session)
        _require_not_below_free(book, spec.plan, terms)
        version = book.current_terms(spec.plan).version + 1
        price_id = None
        if spec.sold_per_seat:
            # Hands the connection back to the pool while Stripe creates the price.
            await self._session.commit()
            price_id = await self._create_terms_price(
                spec.plan, version, int(terms.unit_amount or 0)
            )
        try:
            # Every publish takes the same lock, since the Free floor spans the plans.
            await self._session.execute(
                select(func.pg_advisory_xact_lock(func.hashtextextended("billing:plan_terms", 0)))
            )
            await stage_default_plan_terms(self._session)
            book = await load_terms_book(self._session)
            before = book.current_terms(spec.plan)
            if before.version + 1 != version:
                raise ConflictError(
                    "Plan terms", "another version was published meanwhile. Reload and try again."
                )
            _require_not_below_free(book, spec.plan, terms)
            sweep = raises_a_cap(before.terms, terms) or await self._sweep_unfinished(before)
            row = BillingPlanTerms(
                plan=spec.plan,
                version=version,
                unit_amount=terms.unit_amount,
                min_seats=terms.min_seats,
                max_seats=terms.max_seats,
                member_cap=terms.member_cap,
                storage_gib=terms.storage_gib,
                storage_per_seat=terms.storage_per_seat,
                stripe_price_id=price_id,
                note=clean_note,
                created_by_user_id=actor_user_id,
                # No organization gains a cap, so nothing waits on a sweep.
                caps_reapplied_at=None if sweep else datetime.now(UTC),
            )
            self._session.add(row)
            await self._session.flush()
            await write_audit_event(
                self._session,
                organization_id=None,
                actor_user_id=actor_user_id,
                action=Action.SYSTEM_BILLING_PLAN_TERMS_PUBLISHED,
                resource_type=AuditResourceType.DEPLOYMENT,
                resource_id=row.id,
                details={
                    "plan": spec.id,
                    "version": version,
                    "note": clean_note,
                    "before": {"version": before.version, **terms_details(before.terms)},
                    "after": terms_details(terms),
                },
            )
            terms_id = row.id
            await self._session.commit()
        except Exception:
            await self._session.rollback()
            raise
        if sweep:
            await queue_caps_reapply(spec.plan, terms_id)
        return (await self._summaries((spec,)))[0]

    async def _sweep_unfinished(self, version: TermsVersion) -> bool:
        """The reconcile schedule restarts only the current version's sweep, so a new version
        takes over one its predecessor left unfinished.
        """
        if version.id is None:
            return False
        swept = await self._session.scalar(
            select(BillingPlanTerms.caps_reapplied_at).where(BillingPlanTerms.id == version.id)
        )
        return swept is None

    async def _summaries(self, specs: Iterable[PlanSpec]) -> tuple[PlanTermsSummary, ...]:
        """One history query and one grouped count query, whatever the number of plans."""
        chosen = tuple(specs)
        plans = [spec.plan for spec in chosen]
        history = await self._history(plans)
        counts = await self._counts(plans)
        summaries = []
        for spec in chosen:
            entries = history.get(spec.plan) or (
                TermsEntry(
                    version=shipped_version(spec.plan), note="", created_by=None, created_at=None
                ),
            )
            summaries.append(
                PlanTermsSummary(
                    spec=spec,
                    current=entries[0],
                    history=entries,
                    pinned_older_count=counts.get((spec.plan, _Count.PINNED_OLDER), 0),
                    price_behind_count=counts.get((spec.plan, _Count.PRICE_BEHIND), 0),
                )
            )
        return tuple(summaries)

    async def _history(self, plans: list[BillingPlan]) -> dict[BillingPlan, tuple[TermsEntry, ...]]:
        newest = _newest_versions()
        rows = (
            await self._session.execute(
                select(BillingPlanTerms, User.full_name, User.email)
                .join(newest, newest.c.plan == BillingPlanTerms.plan)
                .outerjoin(User, User.id == BillingPlanTerms.created_by_user_id)
                .where(
                    BillingPlanTerms.plan.in_(plans),
                    # Versions of a plan are numbered without gaps.
                    BillingPlanTerms.version > newest.c.version - MAX_HISTORY,
                )
                .order_by(BillingPlanTerms.plan, BillingPlanTerms.version.desc())
            )
        ).all()
        history: dict[BillingPlan, list[TermsEntry]] = {}
        for row in rows:
            history.setdefault(row.BillingPlanTerms.plan, []).append(
                TermsEntry(
                    version=to_terms_version(row.BillingPlanTerms),
                    note=row.BillingPlanTerms.note,
                    created_by=row.full_name or row.email,
                    created_at=row.BillingPlanTerms.created_at,
                )
            )
        return {plan: tuple(entries) for plan, entries in history.items()}

    async def _counts(self, plans: list[BillingPlan]) -> dict[tuple[BillingPlan, _Count], int]:
        """Live organizations pinned to an older version of each plan, by either side, and
        live subscriptions paying another price than their organization's.
        """
        newest = _newest_versions()
        older = (
            select(BillingPlanTerms.id, BillingPlanTerms.plan)
            .join(newest, newest.c.plan == BillingPlanTerms.plan)
            .where(BillingPlanTerms.plan.in_(plans), BillingPlanTerms.version < newest.c.version)
            .subquery()
        )
        live = Organization.deleted_at.is_(None)
        by_terms = (
            select(older.c.plan, BillingAccount.id)
            .join(BillingAccount, BillingAccount.terms_id == older.c.id)
            .join(Organization, Organization.id == BillingAccount.organization_id)
            .where(live)
        )
        by_comp = (
            select(older.c.plan, BillingAccount.id)
            .join(BillingAccount, BillingAccount.comp_terms_id == older.c.id)
            .join(Organization, Organization.id == BillingAccount.organization_id)
            .where(
                live,
                BillingAccount.comp_plan == older.c.plan,
                or_(
                    BillingAccount.comp_until.is_(None),
                    BillingAccount.comp_until > datetime.now(UTC),
                ),
            )
        )
        # The union counts an organization once when both its sides sit on older versions.
        pinned = union(by_terms, by_comp).subquery()
        pinned_counts = select(
            pinned.c.plan, literal(_Count.PINNED_OLDER.value).label("kind"), func.count()
        ).group_by(pinned.c.plan)
        behind_counts = (
            select(
                BillingAccount.plan, literal(_Count.PRICE_BEHIND.value).label("kind"), func.count()
            )
            .join(Organization, Organization.id == BillingAccount.organization_id)
            .where(live, BillingAccount.plan.in_(plans), price_behind())
            .group_by(BillingAccount.plan)
        )
        rows = await self._session.execute(union_all(pinned_counts, behind_counts))
        return {(BillingPlan(row[0]), _Count(row[1])): int(row[2]) for row in rows}


def terms_details(terms: PlanTerms) -> dict[str, Any]:
    return {
        "unit_amount": terms.unit_amount,
        "min_seats": terms.min_seats,
        "max_seats": terms.max_seats,
        "member_cap": terms.member_cap,
        "storage_gib": terms.storage_gib,
        "storage_per_seat": terms.storage_per_seat,
    }


def _newest_versions() -> Subquery:
    return (
        select(BillingPlanTerms.plan, func.max(BillingPlanTerms.version).label("version"))
        .group_by(BillingPlanTerms.plan)
        .subquery()
    )


def _plan_spec(plan: BillingPlan | None) -> PlanSpec:
    if plan is None:
        raise ValidationError("plan", "Choose a plan.")
    return BILLING_CATALOG.plan(plan)


def _require_valid(spec: PlanSpec, terms: PlanTerms) -> None:
    try:
        validate_plan_terms(spec, terms, currency=BILLING_CATALOG.currency)
    except PlanTermsError as exc:
        raise ValidationError(exc.field, str(exc)) from None


def _require_not_below_free(book: TermsBook, plan: BillingPlan, terms: PlanTerms) -> None:
    candidate = {spec.plan: book.current_terms(spec.plan).terms for spec in BILLING_CATALOG.plans}
    candidate[plan] = terms
    if plan_below_free(candidate) is not None:
        raise BillingTermsBelowFreeError()
