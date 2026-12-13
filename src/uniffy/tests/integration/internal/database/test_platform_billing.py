"""Billing reads, the operator list and comps against PostgreSQL."""

from types import SimpleNamespace as NS

import pytest
import pytest_asyncio
from sqlalchemy import and_, delete, select, text, update

from uniffy.core.audit.actions import Action
from uniffy.core.models.audit.event import AuditEvent
from uniffy.core.models.billing import BillingAccount, BillingPlan, BillingStatus
from uniffy.core.models.files.storage_quota import StorageQuota
from uniffy.core.models.files.storage_usage import StorageUsage
from uniffy.core.models.login.organization import Organization
from uniffy.core.models.login.organization_member import OrganizationMember
from uniffy.core.models.login.user import User
from uniffy.core.types import generate_id
from uniffy.domains.billing.catalog import GIB
from uniffy.domains.billing.operations import BillingOperations
from uniffy.domains.billing.platform.operations import PlatformBillingOperations
from uniffy.domains.files.quota.caps import org_used_bytes
from uniffy.domains.organizations.caps import active_member_count
from uniffy.tests.integration.internal.database.conftest import seed_env, teardown_env

pytestmark = [pytest.mark.asyncio(loop_scope="session"), pytest.mark.usefixtures("billing_on")]

COMP_REASON = "design partner"


@pytest_asyncio.fixture(loop_scope="session")
async def orgs(session):
    """Two organizations sharing a search token; the first org's admin is a platform operator."""
    token = f"pb{generate_id().hex[-10:]}"
    first = await seed_env(session)
    second = await seed_env(session)
    seeded = (first, second)
    try:
        for index, env in enumerate(seeded):
            await session.execute(
                update(Organization)
                .where(Organization.id == env.org_id)
                .values(name=f"{token} {index}")
            )
        await session.execute(
            update(User).where(User.id == first.admin_id).values(is_system_admin=True)
        )
        await session.commit()
        yield NS(token=token, first=first, second=second, operator_id=first.admin_id)
    finally:
        await session.rollback()
        org_ids = [env.org_id for env in seeded]
        for model in (BillingAccount, StorageQuota, StorageUsage):
            await session.execute(delete(model).where(model.organization_id.in_(org_ids)))
        await session.execute(text("SET LOCAL uniffy.audit_maintenance = 'on'"))
        await session.execute(
            delete(AuditEvent).where(
                and_(AuditEvent.organization_id.is_(None), AuditEvent.resource_id.in_(org_ids))
            )
        )
        await session.commit()
        for env in seeded:
            await teardown_env(session, env)


@pytest_asyncio.fixture(loop_scope="session")
async def crowded(session, orgs):
    """Four more active members in the first org, six in all: one past the smallest paid plan."""
    suffix = generate_id().hex[-10:]
    users = [
        User(email=f"pb-crowd-{index}-{suffix}@test.local", username=f"pb-crowd-{index}-{suffix}")
        for index in range(4)
    ]
    session.add_all(users)
    await session.flush()
    user_ids = [user.id for user in users]
    session.add_all([
        OrganizationMember(user_id=user_id, organization_id=orgs.first.org_id)
        for user_id in user_ids
    ])
    await session.commit()
    try:
        yield user_ids
    finally:
        await session.rollback()
        await session.execute(
            delete(OrganizationMember).where(OrganizationMember.user_id.in_(user_ids))
        )
        await session.execute(delete(User).where(User.id.in_(user_ids)))
        await session.commit()


async def _org(session, org_id) -> Organization:
    return await session.scalar(
        select(Organization)
        .where(Organization.id == org_id)
        .execution_options(populate_existing=True)
    )


async def test_a_comp_writes_the_caps_and_keeps_the_reason_off_the_tenant_log(session, orgs) -> None:
    operations = PlatformBillingOperations(session)

    row = await operations.set_comp(
        actor_user_id=orgs.operator_id,
        organization_id=orgs.first.org_id,
        plan=BillingPlan.TEAM,
        seats=6,
        until=None,
        reason=COMP_REASON,
    )

    assert row.account.entitlement.plan is BillingPlan.TEAM
    assert row.account.comp_reason == COMP_REASON
    org = await _org(session, orgs.first.org_id)
    assert (org.plan, org.max_members) == ("team", 6)
    quota = await session.scalar(
        select(StorageQuota).where(StorageQuota.organization_id == orgs.first.org_id)
    )
    assert (quota.org_quota_bytes, quota.enforce) == (6 * 250 * GIB, True)

    tenant = await session.scalar(
        select(AuditEvent).where(
            AuditEvent.organization_id == orgs.first.org_id,
            AuditEvent.action == Action.BILLING_COMP_SET,
        )
    )
    platform = await session.scalar(
        select(AuditEvent).where(
            AuditEvent.organization_id.is_(None),
            AuditEvent.resource_id == orgs.first.org_id,
            AuditEvent.action == Action.SYSTEM_BILLING_COMP_SET,
        )
    )
    assert tenant is not None and platform is not None
    assert tenant.details == {
        "plan": "team",
        "seats": 6,
        "until": None,
        "effective_plan": "team",
        "effective_seats": 6,
        "effective_source": "comp",
    }
    assert platform.details == {**tenant.details, "reason": COMP_REASON}


async def test_clearing_the_comp_falls_back_to_free(session, orgs) -> None:
    operations = PlatformBillingOperations(session)
    await operations.set_comp(
        actor_user_id=orgs.operator_id,
        organization_id=orgs.first.org_id,
        plan=BillingPlan.BUSINESS,
        seats=20,
        until=None,
        reason="pilot",
    )

    row = await operations.clear_comp(
        actor_user_id=orgs.operator_id, organization_id=orgs.first.org_id, reason="pilot over"
    )

    assert row.account.entitlement.plan is BillingPlan.FREE
    assert row.account.comp_plan is None
    org = await _org(session, orgs.first.org_id)
    assert (org.plan, org.max_members) == ("free", 5)
    assert row.storage_quota_bytes == 10 * GIB


async def test_an_organization_without_a_billing_row_lists_as_free(session, orgs) -> None:
    page = await PlatformBillingOperations(session).list_accounts(
        actor_user_id=orgs.operator_id,
        search=orgs.token,
        over_limit=False,
        page_size=0,
        cursor=None,
    )

    rows = {row.organization_id: row for row in page.rows}
    assert set(rows) == {orgs.first.org_id, orgs.second.org_id}
    second = rows[orgs.second.org_id]
    assert second.account.entitlement.plan is BillingPlan.FREE
    assert second.account.status is BillingStatus.NONE
    assert second.active_members == 2
    assert second.over_limit is False
    assert [offer.spec.plan for offer in page.plans] == list(BillingPlan)


async def test_the_over_limit_filter_finds_member_and_storage_overruns(
    session, orgs, crowded
) -> None:
    operations = PlatformBillingOperations(session)
    # Six active members against five comped seats.
    await operations.set_comp(
        actor_user_id=orgs.operator_id,
        organization_id=orgs.first.org_id,
        plan=BillingPlan.TEAM,
        seats=5,
        until=None,
        reason="tiny",
    )

    async def over_limit_ids() -> set:
        page = await operations.list_accounts(
            actor_user_id=orgs.operator_id,
            search=orgs.token,
            over_limit=True,
            page_size=0,
            cursor=None,
        )
        assert all(row.over_limit for row in page.rows)
        return {row.organization_id for row in page.rows}

    assert await over_limit_ids() == {orgs.first.org_id}

    session.add_all([
        StorageQuota(organization_id=orgs.second.org_id, org_quota_bytes=100, enforce=False),
        StorageUsage(
            organization_id=orgs.second.org_id, user_id=orgs.second.member_id, used_bytes=500
        ),
    ])
    await session.commit()
    # An unenforced quota is no cap.
    assert await over_limit_ids() == {orgs.first.org_id}

    await session.execute(
        update(StorageQuota)
        .where(StorageQuota.organization_id == orgs.second.org_id)
        .values(enforce=True)
    )
    await session.commit()
    assert await over_limit_ids() == {orgs.first.org_id, orgs.second.org_id}


async def test_get_billing_reads_usage_without_creating_rows(session, orgs) -> None:
    session.add(
        StorageUsage(
            organization_id=orgs.second.org_id, user_id=orgs.second.member_id, used_bytes=4096
        )
    )
    await session.commit()

    overview = await BillingOperations(session).get_billing(orgs.second.admin_id, orgs.second.org_id)

    assert overview.can_manage is False
    assert overview.account.entitlement.plan is BillingPlan.FREE
    assert overview.usage.active_members == 2
    assert overview.usage.storage_used_bytes == 4096
    assert overview.usage.storage_quota_bytes is None
    assert {offer.spec.plan for offer in overview.offers} == set(BillingPlan)
    for model in (BillingAccount, StorageQuota):
        created = await session.scalar(
            select(model.id).where(model.organization_id == orgs.second.org_id)
        )
        assert created is None


async def test_pages_walk_every_organization_once(session, orgs) -> None:
    operations = PlatformBillingOperations(session)
    seen = []
    cursor = None
    for _ in range(3):
        page = await operations.list_accounts(
            actor_user_id=orgs.operator_id,
            search=orgs.token,
            over_limit=False,
            page_size=1,
            cursor=cursor,
        )
        seen.extend(row.organization_id for row in page.rows)
        cursor = page.next_cursor
        if cursor is None:
            break

    assert sorted(seen) == sorted([orgs.first.org_id, orgs.second.org_id])
    assert cursor is None


async def test_usage_counts_follow_each_listed_organization(session, orgs, crowded) -> None:
    session.add_all([
        StorageUsage(
            organization_id=orgs.first.org_id, user_id=orgs.first.member_id, used_bytes=700
        ),
        StorageUsage(organization_id=orgs.first.org_id, user_id=orgs.first.admin_id, used_bytes=300),
        StorageUsage(
            organization_id=orgs.second.org_id, user_id=orgs.second.member_id, used_bytes=50
        ),
    ])
    await session.execute(
        update(OrganizationMember)
        .where(OrganizationMember.user_id == crowded[1])
        .values(is_active=False)
    )
    await session.commit()

    rows = (
        await session.execute(
            select(
                Organization.id,
                active_member_count(Organization.id).label("members"),
                org_used_bytes(Organization.id).label("used"),
            ).where(Organization.id.in_([orgs.first.org_id, orgs.second.org_id]))
        )
    ).all()

    # Each row counts its own organization only; the deactivated member counts for nothing.
    assert {row.id: (row.members, row.used) for row in rows} == {
        orgs.first.org_id: (5, 1000),
        orgs.second.org_id: (2, 50),
    }
    for org_id, expected in ((orgs.first.org_id, (5, 1000)), (orgs.second.org_id, (2, 50))):
        alone = (
            await session.execute(select(active_member_count(org_id), org_used_bytes(org_id)))
        ).one()
        assert tuple(alone) == expected
