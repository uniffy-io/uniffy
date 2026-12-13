"""Reading, locking and creating an organization's billing row."""

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import Select, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.billing import BillingAccount, BillingPlan, BillingPlanTerms, BillingStatus
from uniffy.core.types import generate_id


async def get_billing_account(session: AsyncSession, organization_id: UUID) -> BillingAccount | None:
    return await session.scalar(_by_organization(organization_id))


async def lock_billing_account(
    session: AsyncSession, organization_id: UUID, *, shared: bool = False
) -> BillingAccount | None:
    """Every Stripe call for one organization runs under the exclusive lock, so concurrent jobs
    write Stripe state in the order they read it. `shared` only holds the row still, so a plan
    change waits for the caller's commit.
    """
    return await session.scalar(_by_organization(organization_id).with_for_update(read=shared))


async def lock_billing_account_by_customer(
    session: AsyncSession, customer_id: str | None
) -> BillingAccount | None:
    if not customer_id:
        return None
    return await session.scalar(
        select(BillingAccount)
        .where(BillingAccount.stripe_customer_id == customer_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )


async def stage_billing_account(session: AsyncSession, organization_id: UUID) -> BillingAccount:
    """Returns the row locked for update, inserting a Free one pinned to the current Free terms
    first if needed; never commits.
    """
    now = datetime.now(UTC)
    current_free_terms = (
        select(BillingPlanTerms.id)
        .where(BillingPlanTerms.plan == BillingPlan.FREE)
        .order_by(BillingPlanTerms.version.desc())
        .limit(1)
        .scalar_subquery()
    )
    await session.execute(
        pg_insert(BillingAccount)
        .values(
            id=generate_id(),
            organization_id=organization_id,
            plan=BillingPlan.FREE,
            status=BillingStatus.NONE,
            cancel_at_period_end=False,
            terms_id=current_free_terms,
            created_at=now,
            updated_at=now,
        )
        .on_conflict_do_nothing(index_elements=["organization_id"])
    )
    account = await lock_billing_account(session, organization_id)
    if account is None:
        raise RuntimeError("billing account upsert returned no row")
    return account


def _by_organization(organization_id: UUID) -> Select[tuple[BillingAccount]]:
    # A worker may have written the row since this session last read it.
    return (
        select(BillingAccount)
        .where(BillingAccount.organization_id == organization_id)
        .execution_options(populate_existing=True)
    )
