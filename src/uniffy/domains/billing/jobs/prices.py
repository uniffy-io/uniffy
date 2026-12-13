"""Creating the Stripe prices plans and organizations buy at, and moving a subscription to one."""

from collections.abc import Mapping
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from loguru import logger
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.audit.actions import Action
from uniffy.core.auth.identity import require_system_admin
from uniffy.core.errors import NotFoundError, PermissionDeniedError, ValidationError
from uniffy.core.models.billing import BillingPlan
from uniffy.domains.billing.accounts import lock_billing_account
from uniffy.domains.billing.catalog import BILLING_CATALOG, PlanSpec
from uniffy.domains.billing.config import BillingConfig
from uniffy.domains.billing.entitlements import ENDED_STATUSES
from uniffy.domains.billing.errors import (
    BillingActorRefusedError,
    BillingNoSubscriptionError,
    BillingPriceUnavailableError,
)
from uniffy.domains.billing.jobs.common import job_nonce, read_held_subscription, stripe_client
from uniffy.domains.billing.jobs.contracts import CreatePriceResult, MovePriceResult
from uniffy.domains.billing.overview import has_subscription
from uniffy.domains.billing.prices import load_organization_prices
from uniffy.domains.billing.stripe import idempotency_key
from uniffy.domains.billing.stripe import prices as stripe_prices
from uniffy.domains.billing.sync import (
    OperatorChange,
    SyncSource,
    parse_subscription,
    stage_subscription,
)
from uniffy.domains.billing.terms import TermsBook, load_account_terms
from uniffy.infrastructure.database import open_session

logger = logger.bind(component="billing.jobs.prices")

# The new price bills from the next renewal; nothing is credited or charged for this period.
NO_PRORATION = "none"


async def create_terms_price(
    config: BillingConfig, plan: str, version: int, unit_amount: int
) -> CreatePriceResult:
    spec = _paid_spec(plan)
    async with stripe_client(config) as stripe:
        price_id = await stripe_prices.create_terms_price(stripe, spec, version, unit_amount)
    return {"price_id": price_id}


async def create_custom_price(
    ctx: Mapping[str, Any],
    config: BillingConfig,
    organization_id: UUID,
    plan: str,
    unit_amount: int,
) -> CreatePriceResult:
    spec = _paid_spec(plan)
    async with stripe_client(config) as stripe:
        price_id = await stripe_prices.create_custom_price(
            stripe, spec, organization_id, unit_amount, nonce=job_nonce(ctx)
        )
    return {"price_id": price_id}


async def move_price(
    config: BillingConfig,
    organization_id: UUID,
    actor_user_id: UUID,
    reason: str,
    *,
    apply_current_terms: bool,
    expected_price_id: str | None,
    expected_terms_id: UUID | None,
) -> MovePriceResult:
    """Moves the live subscription to its organization's price for the plan it holds, without
    proration, so the next renewal charges it. The limits stay unless `apply_current_terms`
    pins the plan's current terms at once, which also runs when the price was already current.
    A move whose confirmed price or terms are no longer current is skipped.
    """
    now = datetime.now(UTC)
    async with open_session() as session, stripe_client(config) as stripe:
        # A move queued for a whole plan can run long after the operator confirmed it.
        await _require_operator(session, actor_user_id)
        account = await lock_billing_account(session, organization_id)
        if account is None or not has_subscription(account):
            raise BillingNoSubscriptionError()
        current = await read_held_subscription(
            session, stripe, account, now, source=SyncSource.OPERATOR
        )
        if current is None:
            await session.commit()
            raise BillingNoSubscriptionError()
        book = await load_account_terms(session, account)
        state = parse_subscription(current)
        if state.status in ENDED_STATUSES:
            await stage_subscription(
                session, account, current, now, source=SyncSource.OPERATOR, book=book
            )
            await session.commit()
            raise BillingNoSubscriptionError()
        target = (await load_organization_prices(session, organization_id, book)).get(state.plan)
        if target is None:
            raise BillingPriceUnavailableError()
        if _confirmed_target_changed(
            book,
            state.plan,
            target.price_id,
            expected_price_id=expected_price_id,
            expected_terms_id=expected_terms_id if apply_current_terms else None,
        ):
            logger.info(
                "Price move skipped; the price or terms changed since it was confirmed",
                organization_id=str(organization_id),
            )
            return {"moved": False}
        moved = state.price_id != target.price_id
        updated = current
        if moved:
            updated = await stripe.update_subscription(
                state.subscription_id,
                {
                    "items": [
                        {"id": state.item_id, "price": target.price_id, "quantity": state.seats}
                    ],
                    "proration_behavior": NO_PRORATION,
                },
                # Both ends of the move: a custom price is never reused, so the same pair
                # within Stripe's replay window is the same move retried.
                idempotency_key=idempotency_key(
                    "price-move",
                    state.subscription_id,
                    state.price_id or "unpriced",
                    target.price_id,
                ),
            )
        operator_change = None
        if moved or apply_current_terms:
            operator_change = OperatorChange(
                tenant_action=Action.BILLING_PRICE_MOVED,
                platform_action=Action.SYSTEM_BILLING_PRICE_MOVED,
                reason=reason,
            )
        # Written only now, so no organization or quota row was held while Stripe answered.
        await stage_subscription(
            session,
            account,
            updated,
            now,
            source=SyncSource.OPERATOR,
            # Without a move, whatever Stripe changed meanwhile is not the operator's doing.
            actor_user_id=actor_user_id if operator_change else None,
            operator_change=operator_change,
            apply_current_terms=apply_current_terms,
            book=book,
        )
        await session.commit()
    return {"moved": moved}


def _confirmed_target_changed(
    book: TermsBook,
    plan: BillingPlan,
    price_id: str,
    *,
    expected_price_id: str | None,
    expected_terms_id: UUID | None,
) -> bool:
    """A job an older release queued carries no expectation and moves to whatever is current."""
    if expected_price_id is not None and price_id != expected_price_id:
        return True
    return expected_terms_id is not None and book.current_terms(plan).id != expected_terms_id


async def _require_operator(session: AsyncSession, actor_user_id: UUID) -> None:
    try:
        await require_system_admin(session, actor_user_id)
    except NotFoundError, PermissionDeniedError:
        raise BillingActorRefusedError() from None


def _paid_spec(plan: str) -> PlanSpec:
    spec = BILLING_CATALOG.plan(BillingPlan(plan)) if plan in BillingPlan else None
    if spec is None or not spec.sold_per_seat:
        raise ValidationError("plan", "Only a plan sold per seat has a price")
    return spec
