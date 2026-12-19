"""Billing effects of deleting and restoring an organization; both are no-ops with billing off."""

from datetime import UTC, datetime
from uuid import UUID

from loguru import logger
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.jobs import JobEnqueueOutcome, enqueue_job_reconnecting
from uniffy.domains.billing.accounts import get_billing_account, stage_billing_account
from uniffy.domains.billing.config import billing_enabled
from uniffy.domains.billing.entitlements import account_entitlement, stage_billing_caps
from uniffy.domains.billing.jobs.contracts import (
    CANCEL_FOR_DELETED_ORG,
    CancelForDeletedOrgArgs,
    cancel_job_id,
)
from uniffy.domains.billing.overview import checkout_open, has_subscription

logger = logger.bind(component="billing.lifecycle")


async def billing_stop_pending(session: AsyncSession, organization_id: UUID) -> bool:
    """True while a deleted organization still has a subscription or checkout to end.

    The billing account is the only record of what to cancel, so it must outlive that work.
    """
    if not billing_enabled():
        return False
    account = await get_billing_account(session, organization_id)
    return account is not None and (
        has_subscription(account) or checkout_open(account, datetime.now(UTC))
    )


async def queue_deleted_organization_cancel(session: AsyncSession, organization_id: UUID) -> None:
    """Runs after the deletion commits. The job ends a live subscription and expires an open
    checkout; the reconcile sweep retries one that was not queued.
    """
    if not billing_enabled():
        return
    account = await get_billing_account(session, organization_id)
    if account is None or not (
        has_subscription(account) or checkout_open(account, datetime.now(UTC))
    ):
        return
    try:
        result = await enqueue_job_reconnecting(
            CANCEL_FOR_DELETED_ORG,
            _job_id=cancel_job_id(organization_id),
            **CancelForDeletedOrgArgs(organization_id=str(organization_id)),
        )
    except Exception as exc:
        logger.warning(
            "Billing stop for a deleted organization not queued",
            organization_id=str(organization_id),
            error_type=type(exc).__name__,
        )
        return
    if result.outcome == JobEnqueueOutcome.UNAVAILABLE:
        logger.warning(
            "Billing stop for a deleted organization not queued",
            organization_id=str(organization_id),
            reason=result.outcome.value,
        )


async def stage_restored_organization_caps(session: AsyncSession, organization_id: UUID) -> None:
    """Free once the deletion cancel ran; a subscription it never reached is still paid for."""
    if not billing_enabled():
        return
    account = await stage_billing_account(session, organization_id)
    await stage_billing_caps(
        session, account, await account_entitlement(session, account, datetime.now(UTC))
    )
