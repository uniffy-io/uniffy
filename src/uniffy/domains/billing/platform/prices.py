"""Custom prices for one organization, and moving subscriptions to their organization's price."""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID

from loguru import logger
from sqlalchemy import and_, delete, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from uniffy.core.audit import write_audit_event
from uniffy.core.audit.actions import Action
from uniffy.core.auth.identity import require_system_admin
from uniffy.core.errors import UNIFFYError, ValidationError
from uniffy.core.models.audit.event import AuditResourceType
from uniffy.core.models.billing import BillingAccount, BillingCustomPrice, BillingPlan
from uniffy.core.models.login.organization import Organization
from uniffy.core.types import generate_id
from uniffy.domains.billing.accounts import get_billing_account, stage_billing_account
from uniffy.domains.billing.audit import require_operator_note, stage_billing_audit
from uniffy.domains.billing.budgets import (
    OPERATOR_MOVE_ALL_BUDGET,
    OPERATOR_PRICE_BUDGET,
    spend_call_budget,
)
from uniffy.domains.billing.catalog import (
    BILLING_CATALOG,
    PlanSpec,
    PlanTermsError,
    require_unit_amount,
)
from uniffy.domains.billing.config import require_billing_config
from uniffy.domains.billing.errors import BillingNoSubscriptionError
from uniffy.domains.billing.overview import checkout_open, has_subscription
from uniffy.domains.billing.platform.operations import PlatformBillingOperations
from uniffy.domains.billing.platform.rows import PlatformBillingRow, price_behind
from uniffy.domains.billing.prices import get_custom_price, load_organization_prices
from uniffy.domains.billing.terms import load_account_terms, load_terms_book

logger = logger.bind(component="billing.platform.prices")

MOVE_ALL_BATCH = 500

# Given the organization, the plan and the per seat amount, creates the Stripe price and
# returns its id. It runs before anything is stored, so a refusal saves nothing.
CustomPriceCreator = Callable[[UUID, BillingPlan, int], Awaitable[str]]


@dataclass(frozen=True, slots=True)
class PriceMove:
    organization_id: UUID
    actor_user_id: UUID
    reason: str
    # Also pin the plan's current terms at once, cuts included.
    apply_current_terms: bool
    # What the operator confirmed; the job skips the move once either is no longer current.
    expected_price_id: str | None
    expected_terms_id: UUID | None


# Moves, or queues the move of, the organization's live subscription to its price; True when it
# moved or was queued.
PriceMover = Callable[[PriceMove], Awaitable[bool]]
# Queues the expiry of the organization's open checkout for the plan when its price changed.
CheckoutCloser = Callable[[UUID, BillingPlan], Awaitable[None]]


@dataclass(frozen=True, slots=True)
class PriceCalls:
    """The Stripe work these operations hand to the egress fleet."""

    create_custom_price: CustomPriceCreator
    move_price: PriceMover
    queue_price_move: PriceMover
    close_stale_checkout: CheckoutCloser


class PlatformPriceOperations:
    def __init__(self, session: AsyncSession, calls: PriceCalls) -> None:
        self._session = session
        self._calls = calls
        self._accounts = PlatformBillingOperations(session)

    async def set_custom_price(
        self,
        *,
        actor_user_id: UUID,
        organization_id: UUID,
        plan: BillingPlan | None,
        unit_amount: int,
        reason: str,
    ) -> PlatformBillingRow:
        """Stored once Stripe has the price, which checkout and plan switches to the plan then
        use; a live subscription on the plan moves to it from its next renewal, and an open
        checkout at the old price is closed.
        """
        require_billing_config()
        await require_system_admin(self._session, actor_user_id)
        clean_reason = require_operator_note("reason", reason)
        spec = _paid_spec(plan)
        try:
            require_unit_amount(unit_amount, currency=BILLING_CATALOG.currency)
        except PlanTermsError as exc:
            raise ValidationError(exc.field, str(exc)) from None
        await self._accounts.require_live_organization(organization_id)
        await spend_call_budget(OPERATOR_PRICE_BUDGET, user_id=actor_user_id)
        held = await get_custom_price(self._session, organization_id, spec.plan)
        if held is None or held.unit_amount != unit_amount:
            # Hands the connection back to the pool while Stripe creates the price.
            await self._session.commit()
            price_id = await self._calls.create_custom_price(organization_id, spec.plan, unit_amount)
            await self._store_custom_price(
                actor_user_id, organization_id, spec, unit_amount, price_id, clean_reason
            )
            await self._close_stale_checkout(organization_id, spec.plan)
        await self._move_if_behind(organization_id, actor_user_id, clean_reason, spec.plan)
        return await self._accounts.row(organization_id)

    async def clear_custom_price(
        self, *, actor_user_id: UUID, organization_id: UUID, plan: BillingPlan | None, reason: str
    ) -> PlatformBillingRow:
        """A live subscription on the plan moves to the list price from its next renewal, and
        an open checkout at the custom price is closed.
        """
        require_billing_config()
        await require_system_admin(self._session, actor_user_id)
        clean_reason = require_operator_note("reason", reason)
        spec = _paid_spec(plan)
        try:
            await self._accounts.require_live_organization(organization_id)
            await spend_call_budget(OPERATOR_PRICE_BUDGET, user_id=actor_user_id)
            # Taken like every price change, so a move never reads a price being replaced.
            await stage_billing_account(self._session, organization_id)
            held = await get_custom_price(self._session, organization_id, spec.plan)
            if held is None:
                await self._session.rollback()
                return await self._accounts.row(organization_id)
            await self._session.execute(
                delete(BillingCustomPrice).where(BillingCustomPrice.id == held.id)
            )
            await stage_billing_audit(
                self._session,
                organization_id,
                actor_user_id,
                tenant_action=Action.BILLING_CUSTOM_PRICE_CLEARED,
                platform_action=Action.SYSTEM_BILLING_CUSTOM_PRICE_CLEARED,
                details={"plan": spec.id, "unit_amount": held.unit_amount},
                operator_details={"reason": clean_reason},
            )
            await self._session.commit()
        except Exception:
            await self._session.rollback()
            raise
        await self._close_stale_checkout(organization_id, spec.plan)
        await self._move_if_behind(organization_id, actor_user_id, clean_reason, spec.plan)
        return await self._accounts.row(organization_id)

    async def move_to_current_price(
        self,
        *,
        actor_user_id: UUID,
        organization_id: UUID,
        reason: str,
        apply_current_terms: bool = False,
    ) -> PlatformBillingRow:
        """Waits for Stripe; the move and its audit pair are written by the egress job. The
        limits stay unless `apply_current_terms` puts the plan's current terms in force now.
        """
        require_billing_config()
        await require_system_admin(self._session, actor_user_id)
        clean_reason = require_operator_note("reason", reason)
        await self._accounts.require_live_organization(organization_id)
        account = await get_billing_account(self._session, organization_id)
        if account is None or not has_subscription(account):
            raise BillingNoSubscriptionError()
        await spend_call_budget(OPERATOR_PRICE_BUDGET, user_id=actor_user_id)
        book = await load_account_terms(self._session, account)
        target = (await load_organization_prices(self._session, organization_id, book)).get(
            account.plan
        )
        move = PriceMove(
            organization_id=organization_id,
            actor_user_id=actor_user_id,
            reason=clean_reason,
            apply_current_terms=apply_current_terms,
            expected_price_id=target.price_id if target is not None else None,
            expected_terms_id=book.current_terms(account.plan).id if apply_current_terms else None,
        )
        await self._session.commit()
        await self._calls.move_price(move)
        return await self._accounts.row(organization_id)

    async def move_all_to_current_price(
        self,
        *,
        actor_user_id: UUID,
        plan: BillingPlan | None,
        reason: str,
        apply_current_terms: bool = False,
    ) -> int:
        """Queues one move per live subscription on the plan paying another price than its
        organization's, and answers how many were queued. Each move carries the price and terms
        this confirm saw, so one that runs after they changed again is skipped.
        """
        require_billing_config()
        await require_system_admin(self._session, actor_user_id)
        clean_reason = require_operator_note("reason", reason)
        spec = _paid_spec(plan)
        await spend_call_budget(OPERATOR_MOVE_ALL_BUDGET, user_id=actor_user_id)
        current = (await load_terms_book(self._session)).current_terms(spec.plan)
        queued = 0
        after: UUID | None = None
        while True:
            batch = await self._behind(spec.plan, after)
            await self._session.commit()
            for organization_id, custom_price_id in batch:
                queued += await self._calls.queue_price_move(
                    PriceMove(
                        organization_id=organization_id,
                        actor_user_id=actor_user_id,
                        reason=clean_reason,
                        apply_current_terms=apply_current_terms,
                        expected_price_id=custom_price_id or current.stripe_price_id,
                        expected_terms_id=current.id if apply_current_terms else None,
                    )
                )
            if len(batch) < MOVE_ALL_BATCH:
                break
            after = batch[-1][0]
        await write_audit_event(
            self._session,
            organization_id=None,
            actor_user_id=actor_user_id,
            action=Action.SYSTEM_BILLING_PRICE_MOVES_QUEUED,
            resource_type=AuditResourceType.DEPLOYMENT,
            details={
                "plan": spec.id,
                "queued": queued,
                "apply_current_terms": apply_current_terms,
                "reason": clean_reason,
            },
        )
        await self._session.commit()
        return queued

    async def _store_custom_price(
        self,
        actor_user_id: UUID,
        organization_id: UUID,
        spec: PlanSpec,
        unit_amount: int,
        price_id: str,
        reason: str,
    ) -> None:
        try:
            await self._accounts.require_live_organization(organization_id)
            await stage_billing_account(self._session, organization_id)
            previous = await get_custom_price(self._session, organization_id, spec.plan)
            now = datetime.now(UTC)
            await self._session.execute(
                pg_insert(BillingCustomPrice)
                .values(
                    id=generate_id(),
                    organization_id=organization_id,
                    plan=spec.plan,
                    unit_amount=unit_amount,
                    stripe_price_id=price_id,
                    created_by_user_id=actor_user_id,
                    created_at=now,
                )
                .on_conflict_do_update(
                    index_elements=["organization_id", "plan"],
                    set_={
                        "unit_amount": unit_amount,
                        "stripe_price_id": price_id,
                        "created_by_user_id": actor_user_id,
                        "created_at": now,
                    },
                )
            )
            await stage_billing_audit(
                self._session,
                organization_id,
                actor_user_id,
                tenant_action=Action.BILLING_CUSTOM_PRICE_SET,
                platform_action=Action.SYSTEM_BILLING_CUSTOM_PRICE_SET,
                details={
                    "plan": spec.id,
                    "unit_amount": unit_amount,
                    "previous_unit_amount": previous.unit_amount if previous else None,
                },
                operator_details={"reason": reason},
            )
            await self._session.commit()
        except Exception:
            await self._session.rollback()
            raise

    async def _close_stale_checkout(self, organization_id: UUID, plan: BillingPlan) -> None:
        """Queued only after the price change committed, and only while a checkout is open."""
        account = await get_billing_account(self._session, organization_id)
        open_checkout = account is not None and checkout_open(account, datetime.now(UTC))
        await self._session.commit()
        if open_checkout:
            await self._calls.close_stale_checkout(organization_id, plan)

    async def _move_if_behind(
        self, organization_id: UUID, actor_user_id: UUID, reason: str, plan: BillingPlan
    ) -> None:
        """The price change stands either way; a failed move is logged and the operator list
        shows the subscription as behind until it is moved.
        """
        account = await get_billing_account(self._session, organization_id)
        if account is None or not has_subscription(account) or account.plan != plan:
            return
        target = (await load_organization_prices(self._session, organization_id)).get(plan)
        if target is None or account.stripe_price_id == target.price_id:
            return
        await self._session.commit()
        try:
            await self._calls.move_price(
                PriceMove(
                    organization_id=organization_id,
                    actor_user_id=actor_user_id,
                    reason=reason,
                    apply_current_terms=False,
                    expected_price_id=target.price_id,
                    expected_terms_id=None,
                )
            )
        except UNIFFYError as exc:
            logger.warning(
                "Price move after a custom price change failed",
                organization_id=str(organization_id),
                reason=exc.error_reason,
            )

    async def _behind(self, plan: BillingPlan, after: UUID | None) -> list[tuple[UUID, str | None]]:
        """Each organization with its custom price for the plan, if it has one."""
        custom = aliased(BillingCustomPrice)
        query = (
            select(BillingAccount.organization_id, custom.stripe_price_id)
            .join(Organization, Organization.id == BillingAccount.organization_id)
            .outerjoin(
                custom,
                and_(
                    custom.organization_id == BillingAccount.organization_id,
                    custom.plan == BillingAccount.plan,
                ),
            )
            .where(Organization.deleted_at.is_(None), BillingAccount.plan == plan, price_behind())
        )
        if after is not None:
            query = query.where(BillingAccount.organization_id > after)
        rows = await self._session.execute(
            query.order_by(BillingAccount.organization_id).limit(MOVE_ALL_BATCH)
        )
        return [(row.organization_id, row.stripe_price_id) for row in rows]


def _paid_spec(plan: BillingPlan | None) -> PlanSpec:
    if plan is None:
        raise ValidationError("plan", "Choose a plan.")
    spec = BILLING_CATALOG.plan(plan)
    if not spec.sold_per_seat:
        raise ValidationError("plan", "Only a plan sold per seat has a price.")
    return spec
