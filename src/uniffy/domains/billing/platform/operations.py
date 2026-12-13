"""Every organization's billing standing, and the comps and special terms an operator grants."""

from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import or_, select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.audit.actions import Action
from uniffy.core.auth.identity import require_system_admin
from uniffy.core.errors import NotFoundError, ValidationError
from uniffy.core.models.billing import BillingAccount, BillingPlan
from uniffy.core.models.login.organization import Organization
from uniffy.core.pagination import decode_time_cursor, encode_time_cursor
from uniffy.domains.billing.accounts import stage_billing_account
from uniffy.domains.billing.audit import require_operator_note, stage_billing_audit
from uniffy.domains.billing.catalog import BILLING_CATALOG, PlanSpec
from uniffy.domains.billing.config import require_billing_config
from uniffy.domains.billing.entitlements import (
    plan_seat_range,
    resolve_entitlement,
    stage_billing_caps,
)
from uniffy.domains.billing.overview import PlanOffer, load_plan_offers
from uniffy.domains.billing.pins import pin_comp_terms
from uniffy.domains.billing.platform.rows import PlatformBillingRow, rows_query, to_rows
from uniffy.domains.billing.seats import require_seats_in_range
from uniffy.domains.billing.special import (
    clear_special_terms,
    set_special_terms,
    special_details,
    special_terms,
    special_terms_input,
    stored_special_terms,
    validate_special_terms,
)
from uniffy.domains.billing.sync import effective_details
from uniffy.domains.billing.terms import TermsBook, load_account_terms, load_terms_book

DEFAULT_PAGE_SIZE = 50
MAX_PAGE_SIZE = 200


@dataclass(frozen=True, slots=True)
class PlatformBillingPage:
    rows: list[PlatformBillingRow]
    next_cursor: str | None
    plans: tuple[PlanOffer, ...]


@dataclass(frozen=True, slots=True)
class _AccountChange:
    """One operator edit of an account, staged with its caps and audit pair."""

    apply: Callable[[BillingAccount, datetime], None]
    tenant_action: str
    platform_action: str
    details: Mapping[str, Any]
    reason: str


class PlatformBillingOperations:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def require_operator(self, actor_user_id: UUID) -> None:
        require_billing_config()
        await require_system_admin(self._session, actor_user_id)

    async def list_accounts(
        self,
        *,
        actor_user_id: UUID,
        search: str,
        over_limit: bool,
        page_size: int,
        cursor: str | None,
    ) -> PlatformBillingPage:
        require_billing_config()
        await require_system_admin(self._session, actor_user_id)
        size = _clamp_page_size(page_size)
        query, over_limit_expr = rows_query()
        term = search.strip()
        if term:
            query = query.where(
                or_(
                    Organization.name.icontains(term, autoescape=True),
                    Organization.slug.icontains(term, autoescape=True),
                )
            )
        if over_limit:
            query = query.where(over_limit_expr)
        if cursor:
            created_at, organization_id = decode_time_cursor(cursor, "cursor")
            query = query.where(
                tuple_(Organization.created_at, Organization.id)
                < tuple_(created_at, organization_id)
            )
        query = query.order_by(Organization.created_at.desc(), Organization.id.desc()).limit(
            size + 1
        )
        rows = (await self._session.execute(query)).all()
        now = datetime.now(UTC)
        book = await load_terms_book(self._session, [row.BillingAccount for row in rows[:size]])
        page = await to_rows(self._session, rows[:size], now, book)
        next_cursor = None
        if len(rows) > size:
            last = rows[size - 1]
            next_cursor = encode_time_cursor(last.created_at, last.id)
        offers = await load_plan_offers(self._session, book, None, now, organization_id=None)
        return PlatformBillingPage(rows=page, next_cursor=next_cursor, plans=offers)

    async def set_comp(
        self,
        *,
        actor_user_id: UUID,
        organization_id: UUID,
        plan: BillingPlan | None,
        seats: int,
        until: datetime | None,
        reason: str,
    ) -> PlatformBillingRow:
        """The caps move at once; beside a live subscription each takes the larger of the two."""
        require_billing_config()
        await require_system_admin(self._session, actor_user_id)
        clean_reason = require_operator_note("reason", reason)
        spec = _comp_spec(plan)
        now = datetime.now(UTC)
        if until is not None and until <= now:
            raise ValidationError("until", "A comp must end in the future.")

        def apply(account: BillingAccount, at: datetime) -> None:
            account.comp_plan = spec.plan
            account.comp_seats = seats
            account.comp_until = until
            account.comp_reason = clean_reason
            account.comp_set_by_user_id = actor_user_id
            account.updated_at = at

        def validate(book: TermsBook, account: BillingAccount) -> None:
            # A comp reads the current terms, so only a special range widens its seats.
            seat_range = plan_seat_range(book, spec.plan, special=special_terms(account, now))
            require_seats_in_range(seat_range, seats)

        return await self._change(
            actor_user_id,
            organization_id,
            _AccountChange(
                apply=apply,
                tenant_action=Action.BILLING_COMP_SET,
                platform_action=Action.SYSTEM_BILLING_COMP_SET,
                details=_comp_details(spec, seats, until),
                reason=clean_reason,
            ),
            validate=validate,
            pin_comp=True,
        )

    async def clear_comp(
        self, *, actor_user_id: UUID, organization_id: UUID, reason: str
    ) -> PlatformBillingRow:
        """The caps fall back to the subscription, or to Free without one."""
        require_billing_config()
        await require_system_admin(self._session, actor_user_id)
        clean_reason = require_operator_note("reason", reason)
        details: dict[str, Any] = {}

        def apply(account: BillingAccount, at: datetime) -> None:
            account.comp_plan = None
            account.comp_seats = None
            account.comp_until = None
            account.comp_reason = None
            account.comp_set_by_user_id = None
            account.comp_terms_id = None
            account.updated_at = at

        async def held(account: BillingAccount) -> bool:
            if account.comp_plan is None:
                return False
            details.update(
                _comp_details(
                    BILLING_CATALOG.plan(account.comp_plan), account.comp_seats, account.comp_until
                )
            )
            return True

        return await self._change(
            actor_user_id,
            organization_id,
            _AccountChange(
                apply=apply,
                tenant_action=Action.BILLING_COMP_CLEARED,
                platform_action=Action.SYSTEM_BILLING_COMP_CLEARED,
                details=details,
                reason=clean_reason,
            ),
            skip_unless=held,
        )

    async def set_special_terms(
        self,
        *,
        actor_user_id: UUID,
        organization_id: UUID,
        extra_members: int | None,
        extra_storage_gib: int | None,
        min_seats: int | None,
        max_seats: int | None,
        until: datetime | None,
        reason: str,
    ) -> PlatformBillingRow:
        """Replaces any special terms the organization held; the caps move at once."""
        require_billing_config()
        await require_system_admin(self._session, actor_user_id)
        clean_reason = require_operator_note("reason", reason)
        terms = special_terms_input(
            extra_members=extra_members,
            extra_storage_gib=extra_storage_gib,
            min_seats=min_seats,
            max_seats=max_seats,
            until=until,
        )
        validate_special_terms(terms, datetime.now(UTC))

        def apply(account: BillingAccount, at: datetime) -> None:
            set_special_terms(
                account, terms, reason=clean_reason, actor_user_id=actor_user_id, now=at
            )

        return await self._change(
            actor_user_id,
            organization_id,
            _AccountChange(
                apply=apply,
                tenant_action=Action.BILLING_SPECIAL_TERMS_SET,
                platform_action=Action.SYSTEM_BILLING_SPECIAL_TERMS_SET,
                details=special_details(terms),
                reason=clean_reason,
            ),
        )

    async def clear_special_terms(
        self, *, actor_user_id: UUID, organization_id: UUID, reason: str
    ) -> PlatformBillingRow:
        """The caps fall back to the plan's."""
        require_billing_config()
        await require_system_admin(self._session, actor_user_id)
        clean_reason = require_operator_note("reason", reason)
        details: dict[str, Any] = {}

        async def held(account: BillingAccount) -> bool:
            terms = stored_special_terms(account)
            if terms is None:
                return False
            details.update(special_details(terms))
            return True

        return await self._change(
            actor_user_id,
            organization_id,
            _AccountChange(
                apply=clear_special_terms,
                tenant_action=Action.BILLING_SPECIAL_TERMS_CLEARED,
                platform_action=Action.SYSTEM_BILLING_SPECIAL_TERMS_CLEARED,
                details=details,
                reason=clean_reason,
            ),
            skip_unless=held,
        )

    async def row(self, organization_id: UUID, book: TermsBook | None = None) -> PlatformBillingRow:
        query, _ = rows_query()
        row = (
            await self._session.execute(query.where(Organization.id == organization_id))
        ).one_or_none()
        if row is None:
            raise NotFoundError("Organization", str(organization_id))
        return (await to_rows(self._session, [row], datetime.now(UTC), book))[0]

    async def _change(
        self,
        actor_user_id: UUID,
        organization_id: UUID,
        change: _AccountChange,
        *,
        validate: Callable[[TermsBook, BillingAccount], None] | None = None,
        skip_unless: Callable[[BillingAccount], Awaitable[bool]] | None = None,
        pin_comp: bool = False,
    ) -> PlatformBillingRow:
        """Locks the account, applies the change and commits it with its caps and audit pair.
        `skip_unless` answering False leaves the account untouched.
        """
        try:
            await self.require_live_organization(organization_id)
            account = await stage_billing_account(self._session, organization_id)
            if skip_unless is not None and not await skip_unless(account):
                await self._session.rollback()
                return await self.row(organization_id)
            # A new comp pin is the current version, which the book holds too.
            book = await load_account_terms(self._session, account)
            if validate is not None:
                validate(book, account)
            now = datetime.now(UTC)
            change.apply(account, now)
            if pin_comp:
                pin_comp_terms(book, account)
            entitlement = resolve_entitlement(book, account, now)
            await stage_billing_caps(self._session, account, entitlement)
            await stage_billing_audit(
                self._session,
                organization_id,
                actor_user_id,
                tenant_action=change.tenant_action,
                platform_action=change.platform_action,
                details={**change.details, **effective_details(entitlement)},
                operator_details={"reason": change.reason},
            )
            await self._session.commit()
        except Exception:
            await self._session.rollback()
            raise
        return await self.row(organization_id, book)

    async def require_live_organization(self, organization_id: UUID) -> None:
        row = (
            await self._session.execute(
                select(Organization.deleted_at).where(Organization.id == organization_id)
            )
        ).one_or_none()
        if row is None:
            raise NotFoundError("Organization", str(organization_id))
        if row.deleted_at is not None:
            raise ValidationError("organization_id", "The organization is deleted.")


def _comp_spec(plan: BillingPlan | None) -> PlanSpec:
    if plan is None:
        raise ValidationError("plan", "Choose a plan.")
    spec = BILLING_CATALOG.plan(plan)
    if not spec.sold_per_seat:
        raise ValidationError("plan", "A comp grants a paid plan.")
    return spec


def _comp_details(spec: PlanSpec, seats: int | None, until: datetime | None) -> dict[str, Any]:
    return {
        "plan": spec.id,
        "seats": seats,
        "until": until.isoformat() if until is not None else None,
    }


def _clamp_page_size(page_size: int) -> int:
    if page_size <= 0:
        return DEFAULT_PAGE_SIZE
    return min(page_size, MAX_PAGE_SIZE)
