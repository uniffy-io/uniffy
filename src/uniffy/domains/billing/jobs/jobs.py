"""Egress handlers for Stripe calls; each answers a result or `{"error": reason}`, never raises."""

from typing import Any
from uuid import UUID

from loguru import logger

from uniffy.core.models.billing import BillingPlan
from uniffy.domains.billing.config import CheckoutReturn, load_billing_config
from uniffy.domains.billing.errors import BillingReason
from uniffy.domains.billing.jobs import checkout, invoices, prices, subscription
from uniffy.domains.billing.jobs.common import refusal, run_call
from uniffy.domains.billing.jobs.contracts import (
    CloseStaleCheckoutOutcome,
    ConfirmCheckoutOutcome,
    CreateCheckoutOutcome,
    CreatePortalSessionOutcome,
    CreatePriceOutcome,
    ListInvoicesOutcome,
    MovePriceOutcome,
    PreviewChangeOutcome,
    UpdateSubscriptionOutcome,
)

logger = logger.bind(component="billing.jobs.jobs")


async def create_checkout(
    ctx: dict[str, Any],
    organization_id: str,
    actor_user_id: str,
    plan: str,
    seats: int,
    return_to: str = CheckoutReturn.BILLING.value,
) -> CreateCheckoutOutcome:
    config = load_billing_config()
    if config is None:
        return refusal(BillingReason.DISABLED)
    return await run_call(
        "create_checkout",
        checkout.start_checkout(
            ctx,
            config,
            UUID(organization_id),
            UUID(actor_user_id),
            plan,
            seats,
            _checkout_return(return_to),
        ),
    )


async def confirm_checkout(
    ctx: dict[str, Any], organization_id: str, actor_user_id: str, session_id: str
) -> ConfirmCheckoutOutcome:
    config = load_billing_config()
    if config is None:
        return refusal(BillingReason.DISABLED)
    return await run_call(
        "confirm_checkout",
        checkout.confirm_checkout(config, UUID(organization_id), UUID(actor_user_id), session_id),
    )


async def create_portal_session(
    ctx: dict[str, Any], organization_id: str, actor_user_id: str
) -> CreatePortalSessionOutcome:
    config = load_billing_config()
    if config is None:
        return refusal(BillingReason.DISABLED)
    return await run_call(
        "create_portal_session",
        subscription.open_portal(ctx, config, UUID(organization_id), UUID(actor_user_id)),
    )


async def preview_change(
    ctx: dict[str, Any], organization_id: str, plan: str, seats: int
) -> PreviewChangeOutcome:
    config = load_billing_config()
    if config is None:
        return refusal(BillingReason.DISABLED)
    return await run_call(
        "preview_change",
        subscription.preview_change(ctx, config, UUID(organization_id), plan, seats),
    )


async def update_subscription(
    ctx: dict[str, Any],
    organization_id: str,
    actor_user_id: str,
    action: str,
    plan: str | None,
    seats: int | None,
) -> UpdateSubscriptionOutcome:
    config = load_billing_config()
    if config is None:
        return refusal(BillingReason.DISABLED)
    return await run_call(
        "update_subscription",
        subscription.update_subscription(
            ctx, config, UUID(organization_id), UUID(actor_user_id), action, plan, seats
        ),
    )


async def list_invoices(
    ctx: dict[str, Any], organization_id: str, limit: int
) -> ListInvoicesOutcome:
    config = load_billing_config()
    if config is None:
        return refusal(BillingReason.DISABLED)
    return await run_call(
        "list_invoices",
        invoices.recent_invoices(config, UUID(organization_id), limit),
    )


async def create_terms_price(
    ctx: dict[str, Any], plan: str, version: int, unit_amount: int
) -> CreatePriceOutcome:
    config = load_billing_config()
    if config is None:
        return refusal(BillingReason.DISABLED)
    return await run_call(
        "create_terms_price", prices.create_terms_price(config, plan, version, unit_amount)
    )


async def create_custom_price(
    ctx: dict[str, Any], organization_id: str, plan: str, unit_amount: int
) -> CreatePriceOutcome:
    config = load_billing_config()
    if config is None:
        return refusal(BillingReason.DISABLED)
    return await run_call(
        "create_custom_price",
        prices.create_custom_price(ctx, config, UUID(organization_id), plan, unit_amount),
    )


async def move_price(
    ctx: dict[str, Any],
    organization_id: str,
    actor_user_id: str,
    reason: str,
    # Missing from a job an older release queued; the limits then stay and nothing is checked.
    apply_current_terms: bool = False,
    expected_price_id: str | None = None,
    expected_terms_id: str | None = None,
) -> MovePriceOutcome:
    """Also queued unwaited for a whole plan, so a refusal is logged where nobody reads it."""
    config = load_billing_config()
    if config is None:
        return refusal(BillingReason.DISABLED)
    outcome = await run_call(
        "move_price",
        prices.move_price(
            config,
            UUID(organization_id),
            UUID(actor_user_id),
            reason,
            apply_current_terms=apply_current_terms,
            expected_price_id=expected_price_id,
            expected_terms_id=UUID(expected_terms_id) if expected_terms_id else None,
        ),
    )
    refused = outcome.get("error")
    if refused is not None:
        logger.warning("Price move refused", organization_id=organization_id, reason=refused)
    return outcome


async def close_stale_checkout(
    ctx: dict[str, Any], organization_id: str, plan: str
) -> CloseStaleCheckoutOutcome:
    """Queued after an operator changed a price; nobody waits, so a refusal is only logged."""
    config = load_billing_config()
    if config is None:
        return refusal(BillingReason.DISABLED)
    outcome = await run_call(
        "close_stale_checkout",
        checkout.close_stale_checkout(config, UUID(organization_id), BillingPlan(plan)),
    )
    refused = outcome.get("error")
    if refused is not None:
        logger.warning("Stale checkout not closed", organization_id=organization_id, reason=refused)
    return outcome


def _checkout_return(value: str) -> CheckoutReturn:
    """A target this worker does not know yet, from a newer API mid deploy, returns to billing."""
    try:
        return CheckoutReturn(value)
    except ValueError:
        return CheckoutReturn.BILLING
