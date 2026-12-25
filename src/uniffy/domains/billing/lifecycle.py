"""Billing effects of an organization changing hands, ending or coming back.

Every one of them is a no-op with billing off.
"""

from collections.abc import Collection, Mapping
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from loguru import logger
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.jobs import JobEnqueueOutcome, JobRef, enqueue_job_reconnecting
from uniffy.core.models.billing import BillingAccount
from uniffy.domains.billing.accounts import get_billing_account, stage_billing_account
from uniffy.domains.billing.config import billing_enabled
from uniffy.domains.billing.contact import CustomerSettlement, customer_settlement
from uniffy.domains.billing.entitlements import (
    PLAN_HOLDING_STATUSES,
    account_entitlement,
    stage_billing_caps,
)
from uniffy.domains.billing.jobs.contracts import (
    CANCEL_FOR_DELETED_ORG,
    SETTLE_CUSTOMER,
    SYNC_CONTACT,
    CancelForDeletedOrgArgs,
    SettleCustomerArgs,
    SyncContactArgs,
    cancel_job_id,
    contact_job_id,
    settle_job_id,
)
from uniffy.domains.billing.overview import checkout_open, has_subscription

logger = logger.bind(component="billing.lifecycle")


async def paid_organization_ids(
    session: AsyncSession, organization_ids: Collection[UUID]
) -> set[UUID]:
    """The ones whose subscription holds a paid plan, which deleting them ends for good. A plan
    an operator granted is not among them: it comes back with a restore.
    """
    if not organization_ids or not billing_enabled():
        return set()
    rows = await session.scalars(
        select(BillingAccount.organization_id).where(
            BillingAccount.organization_id.in_(organization_ids),
            BillingAccount.stripe_subscription_id.is_not(None),
            BillingAccount.status.in_(PLAN_HOLDING_STATUSES),
        )
    )
    return set(rows)


async def queue_billing_contact_sync(session: AsyncSession, organization_id: UUID) -> None:
    """Runs after a change of owner commits, so receipts stop going to the previous one. The
    reconcile sweep finds a change whose job was not queued.
    """
    if not billing_enabled():
        return
    try:
        account = await get_billing_account(session, organization_id)
    except Exception as exc:
        logger.warning(
            "Billing contact not read after a change of owner",
            organization_id=str(organization_id),
            error_type=type(exc).__name__,
        )
        return
    if account is None or account.stripe_customer_id is None:
        return
    await _queue(
        SYNC_CONTACT,
        contact_job_id(organization_id),
        SyncContactArgs(organization_id=str(organization_id)),
    )


async def billing_stop_pending(session: AsyncSession, organization_id: UUID) -> bool:
    """True while a deleted organization still has something to end at Stripe: a subscription, a
    checkout, or a customer that carries its owner's address.

    The billing account is the only record of what to end, so it must outlive that work. A purge
    that asks early queues the last part itself; asking again retries it.
    """
    if not billing_enabled():
        return False
    account = await get_billing_account(session, organization_id)
    if account is None:
        return False
    now = datetime.now(UTC)
    if has_subscription(account) or checkout_open(account, now):
        return True
    settlement = await customer_settlement(session, account, now)
    if settlement is CustomerSettlement.PENDING:
        await _queue(
            SETTLE_CUSTOMER,
            settle_job_id(organization_id),
            SettleCustomerArgs(organization_id=str(organization_id)),
        )
        return True
    if settlement is CustomerSettlement.ABANDONED:
        # The last chance to name the customer: the purge removes our only link to it.
        logger.error(
            "Stripe customer of a purged organization was never settled; finish it at Stripe",
            organization_id=str(organization_id),
            stripe_customer_id=account.stripe_customer_id,
        )
    return False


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
    await _queue(
        CANCEL_FOR_DELETED_ORG,
        cancel_job_id(organization_id),
        CancelForDeletedOrgArgs(organization_id=str(organization_id)),
    )


async def stage_restored_organization_caps(session: AsyncSession, organization_id: UUID) -> None:
    """Free once the deletion cancel ran; a subscription it never reached is still paid for."""
    if not billing_enabled():
        return
    account = await stage_billing_account(session, organization_id)
    await stage_billing_caps(
        session, account, await account_entitlement(session, account, datetime.now(UTC))
    )


async def _queue(ref: JobRef, job_id: str, args: Mapping[str, Any]) -> None:
    """A queue failure never reaches the caller; the reconcile sweep finds the work again."""
    try:
        result = await enqueue_job_reconnecting(ref, _job_id=job_id, **args)
    except Exception as exc:
        logger.warning(
            "Billing job not queued", job=ref.name, job_id=job_id, error_type=type(exc).__name__
        )
        return
    if result.outcome == JobEnqueueOutcome.UNAVAILABLE:
        logger.warning(
            "Billing job not queued", job=ref.name, job_id=job_id, reason=result.outcome.value
        )
