"""The caps backfill against real rows, and billing rows never blocking an organization purge."""

from uuid import UUID

import pytest
import pytest_asyncio
from sqlalchemy import and_, delete, func, select, text, update

from uniffy.core.audit.actions import Action
from uniffy.core.models.audit.event import AuditEvent
from uniffy.core.models.billing import BillingAccount, BillingEvent
from uniffy.core.models.files.storage_quota import StorageQuota
from uniffy.core.models.login.organization import Organization
from uniffy.core.types import generate_id
from uniffy.domains.billing.accounts import stage_billing_account
from uniffy.domains.billing.backfill import backfill_organization_caps, find_caps_drift
from uniffy.domains.billing.catalog import GIB
from uniffy.tests.integration.internal.database.conftest import seed_env, teardown_env

pytestmark = [pytest.mark.asyncio(loop_scope="session"), pytest.mark.usefixtures("billing_on")]

OPERATOR = "ops@uniffy.test"
REASON = "billing launch"


@pytest_asyncio.fixture(loop_scope="session")
async def billing_env(session):
    seeded = await seed_env(session)
    try:
        yield seeded
    finally:
        await session.rollback()
        await session.execute(
            delete(StorageQuota).where(StorageQuota.organization_id == seeded.org_id)
        )
        await session.execute(text("SET LOCAL uniffy.audit_maintenance = 'on'"))
        await session.execute(
            delete(AuditEvent).where(
                and_(AuditEvent.organization_id.is_(None), AuditEvent.resource_id == seeded.org_id)
            )
        )
        await session.commit()
        await teardown_env(session, seeded)


async def _drift_ids(session) -> set[UUID]:
    return {drift.organization_id for drift in await find_caps_drift(session)}


async def test_an_organization_from_before_billing_gets_free_caps_once(session, billing_env) -> None:
    org_id = billing_env.org_id
    await session.execute(
        update(Organization).where(Organization.id == org_id).values(plan="enterprise")
    )
    await session.commit()
    assert org_id in await _drift_ids(session)

    drift = await backfill_organization_caps(session, org_id, operator=OPERATOR, reason=REASON)

    assert drift is not None
    org = await session.scalar(
        select(Organization)
        .where(Organization.id == org_id)
        .execution_options(populate_existing=True)
    )
    quota = await session.scalar(select(StorageQuota).where(StorageQuota.organization_id == org_id))
    assert (org.plan, org.max_members) == ("free", 5)
    assert (quota.org_quota_bytes, quota.enforce) == (10 * GIB, True)
    tenant = await session.scalar(
        select(AuditEvent).where(
            AuditEvent.organization_id == org_id,
            AuditEvent.action == Action.BILLING_CAPS_BACKFILLED,
        )
    )
    platform = await session.scalar(
        select(AuditEvent).where(
            AuditEvent.organization_id.is_(None),
            AuditEvent.resource_id == org_id,
            AuditEvent.action == Action.SYSTEM_BILLING_CAPS_BACKFILLED,
        )
    )
    assert tenant is not None and platform is not None
    assert tenant.details["previous_plan"] == "enterprise"
    assert platform.details == {**tenant.details, "operator": OPERATOR, "reason": REASON}

    # An admin lowering the quota stays within the plan, so a rerun leaves it alone.
    quota.org_quota_bytes = 2 * GIB
    await session.commit()
    assert org_id not in await _drift_ids(session)
    assert (
        await backfill_organization_caps(session, org_id, operator=OPERATOR, reason=REASON) is None
    )
    count = await session.scalar(
        select(func.count())
        .select_from(AuditEvent)
        .where(
            AuditEvent.organization_id == org_id,
            AuditEvent.action == Action.BILLING_CAPS_BACKFILLED,
        )
    )
    assert count == 1


async def test_a_backfill_for_other_caps_keeps_a_lowered_quota(session, billing_env) -> None:
    org_id = billing_env.org_id
    session.add(StorageQuota(organization_id=org_id, org_quota_bytes=2 * GIB, enforce=True))
    await session.execute(
        update(Organization).where(Organization.id == org_id).values(plan="enterprise")
    )
    await session.commit()

    drift = await backfill_organization_caps(session, org_id, operator=OPERATOR, reason=REASON)

    assert drift is not None
    org = await session.scalar(
        select(Organization)
        .where(Organization.id == org_id)
        .execution_options(populate_existing=True)
    )
    quota = await session.scalar(
        select(StorageQuota)
        .where(StorageQuota.organization_id == org_id)
        .execution_options(populate_existing=True)
    )
    assert (org.plan, org.max_members) == ("free", 5)
    assert (quota.org_quota_bytes, quota.enforce) == (2 * GIB, True)


async def test_purging_an_organization_drops_its_account_and_keeps_its_events(session) -> None:
    seeded = await seed_env(session)
    await stage_billing_account(session, seeded.org_id)
    event = BillingEvent(
        stripe_event_id=f"evt_{generate_id().hex}",
        type="customer.subscription.updated",
        stripe_object_id=f"sub_{generate_id().hex[:12]}",
        organization_id=seeded.org_id,
    )
    session.add(event)
    await session.commit()
    event_id = event.id
    try:
        await teardown_env(session, seeded)

        account = await session.scalar(
            select(BillingAccount).where(BillingAccount.organization_id == seeded.org_id)
        )
        kept = await session.scalar(
            select(BillingEvent)
            .where(BillingEvent.id == event_id)
            .execution_options(populate_existing=True)
        )
        assert account is None
        assert kept is not None and kept.organization_id is None
    finally:
        await session.rollback()
        await session.execute(delete(BillingEvent).where(BillingEvent.id == event_id))
        await session.commit()
