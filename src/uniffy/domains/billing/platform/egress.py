"""The Stripe price work platform operations hand to the egress fleet."""

from uuid import UUID

from loguru import logger

from uniffy.core.jobs import JobEnqueueOutcome, enqueue_job_reconnecting
from uniffy.core.models.billing import BillingPlan
from uniffy.domains.billing.calls import call_billing_job, read_moved, read_price_id
from uniffy.domains.billing.jobs.contracts import (
    CLOSE_STALE_CHECKOUT,
    CREATE_CUSTOM_PRICE,
    CREATE_TERMS_PRICE,
    MOVE_PRICE,
    CloseStaleCheckoutArgs,
    CreateCustomPriceArgs,
    CreateTermsPriceArgs,
    MovePriceArgs,
    price_move_job_id,
)
from uniffy.domains.billing.platform.prices import PriceCalls, PriceMove

logger = logger.bind(component="billing.platform.egress")


async def create_terms_price(plan: BillingPlan, version: int, unit_amount: int) -> str:
    result = await call_billing_job(
        CREATE_TERMS_PRICE,
        CreateTermsPriceArgs(plan=plan.value, version=version, unit_amount=unit_amount),
    )
    return read_price_id(CREATE_TERMS_PRICE, result)


async def create_custom_price(organization_id: UUID, plan: BillingPlan, unit_amount: int) -> str:
    result = await call_billing_job(
        CREATE_CUSTOM_PRICE,
        CreateCustomPriceArgs(
            organization_id=str(organization_id), plan=plan.value, unit_amount=unit_amount
        ),
    )
    return read_price_id(CREATE_CUSTOM_PRICE, result)


async def move_price(move: PriceMove) -> bool:
    result = await call_billing_job(MOVE_PRICE, _move_args(move))
    return read_moved(MOVE_PRICE, result)


async def queue_price_move(move: PriceMove) -> bool:
    """A move that is not queued stays behind in the operator list, ready to queue again."""
    try:
        result = await enqueue_job_reconnecting(
            MOVE_PRICE, _job_id=price_move_job_id(move.organization_id), **_move_args(move)
        )
    except Exception as exc:
        logger.warning(
            "Price move not queued",
            organization_id=str(move.organization_id),
            error_type=type(exc).__name__,
        )
        return False
    return result.outcome == JobEnqueueOutcome.ENQUEUED


async def queue_stale_checkout_close(organization_id: UUID, plan: BillingPlan) -> None:
    """A close that is not queued leaves the checkout to expire within the hour."""
    try:
        result = await enqueue_job_reconnecting(
            CLOSE_STALE_CHECKOUT,
            **CloseStaleCheckoutArgs(organization_id=str(organization_id), plan=plan.value),
        )
    except Exception as exc:
        logger.warning(
            "Stale checkout close not queued",
            organization_id=str(organization_id),
            error_type=type(exc).__name__,
        )
        return
    if result.outcome == JobEnqueueOutcome.UNAVAILABLE:
        logger.warning(
            "Stale checkout close not queued",
            organization_id=str(organization_id),
            reason=result.outcome.value,
        )


def _move_args(move: PriceMove) -> MovePriceArgs:
    return MovePriceArgs(
        organization_id=str(move.organization_id),
        actor_user_id=str(move.actor_user_id),
        reason=move.reason,
        apply_current_terms=move.apply_current_terms,
        expected_price_id=move.expected_price_id,
        expected_terms_id=str(move.expected_terms_id) if move.expected_terms_id else None,
    )


EGRESS_PRICE_CALLS = PriceCalls(
    create_custom_price=create_custom_price,
    move_price=move_price,
    queue_price_move=queue_price_move,
    close_stale_checkout=queue_stale_checkout_close,
)
