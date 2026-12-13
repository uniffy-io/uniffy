"""Billing cases that publish terms run inside one outer transaction rolled back at the end, so
a stored version never becomes the current terms of the shared dev database.
"""

from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace as NS
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from uniffy.core.crypto import OrgCipher
from uniffy.core.models.billing import BillingAccount, BillingPlan, BillingPlanTerms
from uniffy.core.models.files.storage_quota import StorageQuota
from uniffy.core.models.login.organization import Organization
from uniffy.core.models.login.organization_member import OrganizationMember, OrganizationRole
from uniffy.core.models.login.user import User
from uniffy.core.types import generate_id
from uniffy.domains.billing.accounts import stage_billing_account
from uniffy.domains.billing.catalog import PlanTerms
from uniffy.domains.billing.entitlements import stage_new_organization_caps
from uniffy.domains.billing.terms import stage_default_plan_terms
from uniffy.infrastructure.database.session import get_database_url


@asynccontextmanager
async def rolled_back_session() -> AsyncGenerator[AsyncSession]:
    """Its commits release savepoints of the outer transaction."""
    engine = create_async_engine(get_database_url())
    try:
        async with engine.connect() as connection:
            transaction = await connection.begin()
            try:
                async with AsyncSession(
                    connection, expire_on_commit=False, join_transaction_mode="create_savepoint"
                ) as session:
                    # Backend start stores version 1 before any organization exists, so a fresh
                    # database pins organizations the same way a running deployment does.
                    await stage_default_plan_terms(session)
                    await session.commit()
                    yield session
            finally:
                await transaction.rollback()
    finally:
        await engine.dispose()


def same_session(session: AsyncSession) -> Any:
    """An `open_session` stand-in handing out the case's session."""

    @asynccontextmanager
    async def opener() -> AsyncGenerator[AsyncSession]:
        yield session

    return opener


async def stage_operator(session: AsyncSession) -> User:
    suffix = generate_id().hex[-12:]
    user = User(
        email=f"itbilling-op-{suffix}@test.local",
        username=f"itbilling-op-{suffix}",
        hashed_password="x",
        is_system_admin=True,
    )
    session.add(user)
    await session.flush()
    return user


async def stage_org(session: AsyncSession, owner: User | None = None) -> NS:
    """A live organization created the way billing sees one: row, Free pin and Free caps."""
    suffix = generate_id().hex[-12:]
    if owner is None:
        owner = User(
            email=f"itbilling-{suffix}@test.local",
            username=f"itbilling-{suffix}",
            hashed_password="x",
        )
        session.add(owner)
        await session.flush()
    org = Organization(name=f"itbilling {suffix}", slug=f"itbilling-{suffix}")
    session.add(org)
    await session.flush()
    session.add(
        OrganizationMember(user_id=owner.id, organization_id=org.id, role=OrganizationRole.OWNER)
    )
    await OrgCipher(session).provision(org.id, owner.id)
    await stage_new_organization_caps(session, org)
    await session.commit()
    return NS(org_id=org.id, owner_id=owner.id)


async def read_caps(
    session: AsyncSession, organization_id: Any
) -> tuple[str, int | None, int | None]:
    org = await session.get(Organization, organization_id, populate_existing=True)
    quota = await session.scalar(
        select(StorageQuota)
        .where(StorageQuota.organization_id == organization_id)
        .execution_options(populate_existing=True)
    )
    return org.plan, org.max_members, quota.org_quota_bytes if quota else None


async def locked_account(session: AsyncSession, organization_id: Any) -> BillingAccount:
    return await stage_billing_account(session, organization_id)


async def store_version(
    session: AsyncSession, plan: BillingPlan, terms: PlanTerms, **fields: Any
) -> BillingPlanTerms:
    """Stores the plan's next version directly, as a publish would."""
    current = await session.scalar(
        select(func.max(BillingPlanTerms.version)).where(BillingPlanTerms.plan == plan)
    )
    row = BillingPlanTerms(
        plan=plan,
        version=(current or 0) + 1,
        unit_amount=terms.unit_amount,
        min_seats=terms.min_seats,
        max_seats=terms.max_seats,
        member_cap=terms.member_cap,
        storage_gib=terms.storage_gib,
        storage_per_seat=terms.storage_per_seat,
        **fields,
    )
    session.add(row)
    await session.commit()
    return row


def subscription_payload(customer_id: str, price: dict[str, Any], seats: int) -> dict[str, Any]:
    period_end = int((datetime.now(UTC) + timedelta(days=30)).timestamp())
    return {
        "id": f"sub_itbilling_{customer_id}",
        "customer": customer_id,
        "status": "active",
        "cancel_at_period_end": False,
        "cancel_at": None,
        "items": {
            "data": [
                {
                    "id": f"si_itbilling_{customer_id}",
                    "quantity": seats,
                    "price": price,
                    "current_period_end": period_end,
                }
            ]
        },
    }
