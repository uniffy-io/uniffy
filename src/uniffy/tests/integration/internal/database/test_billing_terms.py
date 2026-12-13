"""Versioned plan terms, pins, applied caps, special terms and the caps sweep against PostgreSQL;
every case is rolled back, see `billing_world`.
"""

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock

import pytest
import pytest_asyncio
from sqlalchemy import func, select, text

from uniffy.core.audit.actions import Action
from uniffy.core.errors import ConflictError
from uniffy.core.models.audit.event import AuditEvent
from uniffy.core.models.billing import BillingAccount, BillingPlan, BillingPlanTerms, BillingStatus
from uniffy.core.models.files.storage_quota import StorageQuota
from uniffy.core.models.login.organization import Organization
from uniffy.core.types import generate_id
from uniffy.domains.billing.catalog import BILLING_CATALOG, GIB, PlanTerms
from uniffy.domains.billing.entitlements import account_entitlement, caps_in_line
from uniffy.domains.billing.errors import BillingTermsBelowFreeError
from uniffy.domains.billing.expiry import stage_special_terms_expiry
from uniffy.domains.billing.jobs import maintenance, reapply
from uniffy.domains.billing.platform import terms as platform_terms
from uniffy.domains.billing.platform.operations import PlatformBillingOperations
from uniffy.domains.billing.platform.terms import PlatformTermsOperations
from uniffy.domains.billing.sync import SyncSource, stage_subscription
from uniffy.domains.billing.terms import load_terms_book, stage_default_plan_terms
from uniffy.tests.integration.internal.database.billing_world import (
    locked_account,
    read_caps,
    rolled_back_session,
    same_session,
    stage_operator,
    stage_org,
    store_version,
    subscription_payload,
)

pytestmark = [pytest.mark.asyncio(loop_scope="session"), pytest.mark.usefixtures("billing_on")]

FREE = BILLING_CATALOG.plan(BillingPlan.FREE).defaults
BUSINESS = BILLING_CATALOG.plan(BillingPlan.BUSINESS).defaults


@pytest_asyncio.fixture(loop_scope="session")
async def db(database, monkeypatch):
    async with rolled_back_session() as session:
        monkeypatch.setattr(reapply, "open_session", same_session(session))
        monkeypatch.setattr(platform_terms, "queue_caps_reapply", AsyncMock())
        yield session


async def test_the_seed_stores_version_one_once_and_a_new_organization_pins_it(db) -> None:
    await stage_default_plan_terms(db)
    await stage_default_plan_terms(db)
    counts = dict(
        (
            await db.execute(
                select(BillingPlanTerms.plan, func.count())
                .where(BillingPlanTerms.version == 1)
                .group_by(BillingPlanTerms.plan)
            )
        ).all()
    )
    assert counts == {spec.plan: 1 for spec in BILLING_CATALOG.plans}

    env = await stage_org(db)

    account = await locked_account(db, env.org_id)
    book = await load_terms_book(db, [account])
    assert account.terms_id == book.current_terms(BillingPlan.FREE).id
    assert (account.applied_max_members, account.applied_storage_quota_bytes) == (5, 10 * GIB)
    assert await read_caps(db, env.org_id) == ("free", 5, 10 * GIB)


async def test_a_raise_reaches_an_organization_unless_its_admin_lowered_the_quota(db) -> None:
    plain = await stage_org(db)
    lowered = await stage_org(db)
    quota = await db.scalar(
        select(StorageQuota).where(StorageQuota.organization_id == lowered.org_id)
    )
    quota.org_quota_bytes = 2 * GIB
    await db.commit()

    await store_version(db, BillingPlan.FREE, PlanTerms(None, None, None, 5, 20, False))
    for env in (plain, lowered):
        assert await reapply._reapply_one(env.org_id) is True

    assert await read_caps(db, plain.org_id) == ("free", 5, 20 * GIB)
    assert await read_caps(db, lowered.org_id) == ("free", 5, 2 * GIB)
    for env in (plain, lowered):
        account = await locked_account(db, env.org_id)
        assert account.applied_storage_quota_bytes == 20 * GIB
        assert await caps_in_line(
            db, account, await account_entitlement(db, account, datetime.now(UTC))
        )
        # In line now, so a second pass writes nothing.
        assert await reapply._reapply_one(env.org_id) is False


async def test_a_cut_leaves_a_pinned_organization_alone_and_reaches_a_new_one(db) -> None:
    pinned = await stage_org(db)
    await store_version(db, BillingPlan.FREE, PlanTerms(None, None, None, 4, 8, False))

    assert await reapply._reapply_one(pinned.org_id) is False
    assert await read_caps(db, pinned.org_id) == ("free", 5, 10 * GIB)

    fresh = await stage_org(db)
    assert await read_caps(db, fresh.org_id) == ("free", 4, 8 * GIB)


async def test_a_raise_stays_with_a_pinned_organization_through_a_later_cut(db) -> None:
    pinned = await stage_org(db)
    await store_version(db, BillingPlan.FREE, PlanTerms(None, None, None, 5, 20, False))
    assert await reapply._reapply_one(pinned.org_id) is True
    assert await read_caps(db, pinned.org_id) == ("free", 5, 20 * GIB)

    await store_version(db, BillingPlan.FREE, PlanTerms(None, None, None, 5, 10, False))

    assert await reapply._reapply_one(pinned.org_id) is False
    assert await read_caps(db, pinned.org_id) == ("free", 5, 20 * GIB)
    fresh = await stage_org(db)
    assert await read_caps(db, fresh.org_id) == ("free", 5, 10 * GIB)


async def test_the_book_reads_every_version_from_a_pin_up_to_the_current_one(db) -> None:
    env = await stage_org(db)
    team = BILLING_CATALOG.plan(BillingPlan.TEAM).defaults
    first = await store_version(db, BillingPlan.TEAM, replace(team, storage_gib=250))
    raised = await store_version(db, BillingPlan.TEAM, replace(team, storage_gib=300))
    cut = await store_version(db, BillingPlan.TEAM, replace(team, storage_gib=250))
    account = await locked_account(db, env.org_id)
    account.plan = BillingPlan.TEAM
    account.status = BillingStatus.ACTIVE
    account.seats = 5
    account.terms_id = first.id
    await db.commit()

    book = await load_terms_book(db, [account])

    assert [version.id for version in book.since_pin(first.id, BillingPlan.TEAM)] == [
        first.id,
        raised.id,
        cut.id,
    ]
    entitlement = await account_entitlement(db, account, datetime.now(UTC))
    assert entitlement.storage_quota_bytes == 5 * 300 * GIB


async def test_a_missing_pin_is_filled_with_the_current_version_by_the_sweep(db) -> None:
    env = await stage_org(db)
    account = await locked_account(db, env.org_id)
    account.terms_id = None
    await db.commit()
    raised = await store_version(db, BillingPlan.FREE, PlanTerms(None, None, None, 6, 12, False))

    assert await reapply._reapply_one(env.org_id) is True

    account = await locked_account(db, env.org_id)
    assert account.terms_id == raised.id
    assert await read_caps(db, env.org_id) == ("free", 6, 12 * GIB)


async def test_the_sweep_leaves_caps_billing_never_wrote_to_the_backfill(db) -> None:
    env = await stage_org(db)
    account = await locked_account(db, env.org_id)
    account.applied_max_members = None
    account.applied_storage_quota_bytes = None
    account.terms_id = None
    org = await db.get(Organization, env.org_id)
    org.max_members = None
    await db.commit()
    await store_version(db, BillingPlan.FREE, PlanTerms(None, None, None, 5, 30, False))

    assert await reapply._reapply_one(env.org_id) is False

    account = await locked_account(db, env.org_id)
    assert (account.terms_id, account.applied_max_members) == (None, None)
    org = await db.get(Organization, env.org_id, populate_existing=True)
    assert org.max_members is None


async def test_the_subscription_pin_moves_only_at_a_purchase(db) -> None:
    env = await stage_org(db)
    account = await locked_account(db, env.org_id)
    account.stripe_customer_id = f"cus_itterms{generate_id().hex[-10:]}"
    await db.commit()
    team = BILLING_CATALOG.plan(BillingPlan.TEAM).defaults
    suffix = generate_id().hex[-8:]
    team_v2 = await store_version(
        db, BillingPlan.TEAM, team, stripe_price_id=f"price_itterms_v2_{suffix}"
    )

    async def apply(
        price: dict[str, Any], seats: int, subscription_id: str | None = None
    ) -> BillingAccount:
        account = await locked_account(db, env.org_id)
        payload = subscription_payload(account.stripe_customer_id, price, seats)
        if subscription_id is not None:
            payload["id"] = subscription_id
        await stage_subscription(db, account, payload, datetime.now(UTC), source=SyncSource.WEBHOOK)
        await db.commit()
        return account

    def team_price(price_id: str, unit_amount: int) -> dict[str, Any]:
        return {"id": price_id, "unit_amount": unit_amount, "metadata": {"uniffy_plan": "TEAM"}}

    # A first subscription pins the current version, whatever price it pays.
    account = await apply(team_price(f"price_itterms_old_{suffix}", 700), 6)
    assert (account.terms_id, account.unit_amount) == (team_v2.id, 700)

    # Newer terms with their own price, a seat change, then the subscription on that price,
    # then on a custom price: none of them is a purchase, so the pin stays.
    team_v3 = await store_version(
        db,
        BillingPlan.TEAM,
        replace(team, storage_gib=200),
        stripe_price_id=f"price_itterms_v3_{suffix}",
    )
    account = await apply(team_price(f"price_itterms_old_{suffix}", 700), 7)
    assert account.terms_id == team_v2.id
    account = await apply(team_price(team_v3.stripe_price_id, 800), 7)
    assert (account.terms_id, account.unit_amount) == (team_v2.id, 800)
    account = await apply(team_price(f"price_itterms_custom_{suffix}", 500), 7)
    assert (account.terms_id, account.unit_amount) == (team_v2.id, 500)
    assert await read_caps(db, env.org_id) == ("team", 7, 7 * team.storage_gib * GIB)

    # A switch to another plan, and back, pins each plan's current version.
    business = {
        "id": f"price_itterms_biz_{suffix}",
        "unit_amount": 1500,
        "metadata": {"uniffy_plan": "BUSINESS"},
    }
    account = await apply(business, 7)
    book = await load_terms_book(db, [account])
    assert account.terms_id == book.current_terms(BillingPlan.BUSINESS).id
    account = await apply(team_price(team_v3.stripe_price_id, 800), 7)
    assert account.terms_id == team_v3.id
    assert await read_caps(db, env.org_id) == ("team", 7, 7 * 200 * GIB)

    # So does a new subscription on the same plan.
    team_v4 = await store_version(db, BillingPlan.TEAM, team)
    account = await apply(
        team_price(team_v3.stripe_price_id, 800), 7, subscription_id=f"sub_itterms_new_{suffix}"
    )
    assert account.terms_id == team_v4.id


async def test_special_terms_raise_the_caps_and_clearing_them_falls_back(db) -> None:
    operator = await stage_operator(db)
    env = await stage_org(db)
    operations = PlatformBillingOperations(db)

    row = await operations.set_special_terms(
        actor_user_id=operator.id,
        organization_id=env.org_id,
        extra_members=20,
        extra_storage_gib=500,
        min_seats=None,
        max_seats=None,
        until=None,
        reason="launch partner",
    )

    assert row.account.special is not None
    assert row.account.special.reason == "launch partner"
    assert await read_caps(db, env.org_id) == ("free", 25, 510 * GIB)
    tenant = await db.scalar(
        select(AuditEvent).where(
            AuditEvent.organization_id == env.org_id,
            AuditEvent.action == Action.BILLING_SPECIAL_TERMS_SET,
        )
    )
    platform = await db.scalar(
        select(AuditEvent).where(
            AuditEvent.organization_id.is_(None),
            AuditEvent.resource_id == env.org_id,
            AuditEvent.action == Action.SYSTEM_BILLING_SPECIAL_TERMS_SET,
        )
    )
    assert "reason" not in tenant.details
    assert platform.details == {**tenant.details, "reason": "launch partner"}

    row = await operations.clear_special_terms(
        actor_user_id=operator.id, organization_id=env.org_id, reason="ended"
    )

    assert row.account.special is None
    assert await read_caps(db, env.org_id) == ("free", 5, 10 * GIB)


async def test_lapsed_special_terms_expire_with_an_audit_pair(db) -> None:
    env = await stage_org(db)
    account = await locked_account(db, env.org_id)
    account.special_extra_members = 3
    account.special_until = datetime.now(UTC) + timedelta(minutes=5)
    account.special_reason = "trial extension"
    await db.commit()
    assert await reapply._reapply_one(env.org_id) is True
    assert await read_caps(db, env.org_id) == ("free", 8, 10 * GIB)

    account = await locked_account(db, env.org_id)
    expired = await stage_special_terms_expiry(
        db, account, datetime.now(UTC) + timedelta(minutes=10)
    )
    await db.commit()

    assert expired is True
    assert account.special_extra_members is None
    assert await read_caps(db, env.org_id) == ("free", 5, 10 * GIB)
    actions = set(
        await db.scalars(select(AuditEvent.action).where(AuditEvent.resource_id == env.org_id))
    )
    assert {
        Action.BILLING_SPECIAL_TERMS_EXPIRED,
        Action.SYSTEM_BILLING_SPECIAL_TERMS_EXPIRED,
    } <= actions


async def test_a_free_publish_stores_a_version_and_audits_before_and_after(db) -> None:
    operator = await stage_operator(db)
    raised = PlanTerms(None, None, None, 5, 15, False)

    summary = await PlatformTermsOperations(db, AsyncMock()).publish(
        actor_user_id=operator.id, plan=BillingPlan.FREE, terms=raised, note="more storage"
    )

    assert summary.current.version.terms == raised
    assert summary.current.note == "more storage"
    assert summary.history[0] == summary.current
    platform_terms.queue_caps_reapply.assert_awaited_once_with(
        BillingPlan.FREE, summary.current.version.id
    )
    row = await db.get(BillingPlanTerms, summary.current.version.id)
    assert (row.created_by_user_id, row.stripe_price_id, row.caps_reapplied_at) == (
        operator.id,
        None,
        None,
    )
    audit = await db.scalar(
        select(AuditEvent).where(
            AuditEvent.action == Action.SYSTEM_BILLING_PLAN_TERMS_PUBLISHED,
            AuditEvent.resource_id == row.id,
        )
    )
    assert audit.organization_id is None
    assert audit.details["before"]["storage_gib"] == FREE.storage_gib
    assert audit.details["after"]["storage_gib"] == 15


async def test_a_publish_below_the_free_floor_or_racing_another_stores_nothing(db) -> None:
    operator = await stage_operator(db)
    operations = PlatformTermsOperations(db, AsyncMock())
    before = await db.scalar(select(func.count()).select_from(BillingPlanTerms))

    with pytest.raises(BillingTermsBelowFreeError):
        await operations.publish(
            actor_user_id=operator.id,
            plan=BillingPlan.FREE,
            terms=PlanTerms(None, None, None, 6, 10, False),
            note="too many members",
        )

    # Another version lands while Stripe creates the price for this one.
    async def raced(plan: BillingPlan, version: int, unit_amount: int) -> str:
        await store_version(db, BillingPlan.BUSINESS, BUSINESS)
        return f"price_itterms_raced_{generate_id().hex[-8:]}"

    with pytest.raises(ConflictError):
        await PlatformTermsOperations(db, raced).publish(
            actor_user_id=operator.id, plan=BillingPlan.BUSINESS, terms=BUSINESS, note="race"
        )

    after = await db.scalar(select(func.count()).select_from(BillingPlanTerms))
    assert after == before + 1, "only the racing version was stored"


async def test_a_paid_publish_stores_the_price_the_creator_returned(db) -> None:
    operator = await stage_operator(db)
    price_id = f"price_itterms_paid_{generate_id().hex[-8:]}"
    create_price = AsyncMock(return_value=price_id)
    cheaper = PlanTerms(1200, 5, 500, None, 1024, True)

    summary = await PlatformTermsOperations(db, create_price).publish(
        actor_user_id=operator.id, plan=BillingPlan.BUSINESS, terms=cheaper, note="spring price"
    )

    previous = summary.history[1].version.version
    create_price.assert_awaited_once_with(BillingPlan.BUSINESS, previous + 1, 1200)
    assert summary.current.version.stripe_price_id == price_id


async def test_the_sweep_walks_a_plan_in_batches_and_marks_the_version_swept(
    db, monkeypatch
) -> None:

    orgs = [await stage_org(db) for _ in range(3)]
    for env in orgs:
        account = await locked_account(db, env.org_id)
        account.comp_plan = BillingPlan.BUSINESS
        account.comp_seats = 5
        account.status = BillingStatus.NONE
    await db.commit()
    raised = await store_version(db, BillingPlan.BUSINESS, PlanTerms(1500, 5, 500, None, 2048, True))
    monkeypatch.setattr(reapply, "REAPPLY_BATCH", 2)

    answer = await reapply.reapply_caps({}, "BUSINESS", str(raised.id))

    assert answer["status"] == "done"
    assert answer["walked"] >= 3
    assert answer["failed"] == 0
    for env in orgs:
        assert await read_caps(db, env.org_id) == ("business", 5, 5 * 2048 * GIB)
        account = await locked_account(db, env.org_id)
        assert account.comp_terms_id == raised.id
    await db.refresh(raised)
    assert raised.caps_reapplied_at is not None


async def test_a_payment_that_fails_and_recovers_keeps_the_terms_it_bought(db) -> None:
    env = await stage_org(db)
    account = await locked_account(db, env.org_id)
    account.stripe_customer_id = f"cus_itterms{generate_id().hex[-10:]}"
    await db.commit()
    team = BILLING_CATALOG.plan(BillingPlan.TEAM).defaults
    suffix = generate_id().hex[-8:]
    bought = await store_version(
        db,
        BillingPlan.TEAM,
        replace(team, storage_gib=300),
        stripe_price_id=f"price_itterms_bought_{suffix}",
    )
    price = {"id": bought.stripe_price_id, "unit_amount": 700, "metadata": {"uniffy_plan": "TEAM"}}

    async def apply(status: str) -> BillingAccount:
        account = await locked_account(db, env.org_id)
        payload = subscription_payload(account.stripe_customer_id, price, 5)
        payload["status"] = status
        await stage_subscription(db, account, payload, datetime.now(UTC), source=SyncSource.WEBHOOK)
        await db.commit()
        return account

    assert (await apply("active")).terms_id == bought.id
    await store_version(db, BillingPlan.TEAM, replace(team, storage_gib=250))

    # Unpaid reads Free, and the pin waits for the payment to come back.
    assert (await apply("unpaid")).terms_id == bought.id
    assert await read_caps(db, env.org_id) == ("free", 5, 10 * GIB)
    assert (await apply("active")).terms_id == bought.id
    assert await read_caps(db, env.org_id) == ("team", 5, 5 * 300 * GIB)

    # An ended subscription returns the organization to Free for good.
    ended = await apply("canceled")
    book = await load_terms_book(db, [ended])
    assert ended.terms_id == book.current_terms(BillingPlan.FREE).id


async def _comped_business(session, count: int) -> list[Any]:
    orgs = [await stage_org(session) for _ in range(count)]
    for env in orgs:
        account = await locked_account(session, env.org_id)
        account.comp_plan = BillingPlan.BUSINESS
        account.comp_seats = 5
    await session.commit()
    return orgs


async def test_a_failed_organization_keeps_the_version_unswept_until_a_restart_succeeds(
    db, monkeypatch
) -> None:
    orgs = await _comped_business(db, 3)
    raised = await store_version(db, BillingPlan.BUSINESS, PlanTerms(1500, 5, 500, None, 2048, True))
    failing = orgs[1].org_id
    real_stage = reapply.stage_billing_caps

    async def flaky(session, account, entitlement) -> None:
        if account.organization_id == failing:
            raise RuntimeError("lock timeout")
        await real_stage(session, account, entitlement)

    monkeypatch.setattr(reapply, "stage_billing_caps", flaky)
    monkeypatch.setattr(reapply, "REAPPLY_BATCH", 2)

    answer = await reapply.reapply_caps({}, "BUSINESS", str(raised.id))

    assert (answer["status"], answer["failed"]) == ("incomplete", 1)
    await db.refresh(raised)
    assert raised.caps_reapplied_at is None
    assert raised.caps_sweep_heartbeat_at is not None
    # The stored cursor never passes the organization that failed.
    cursor = raised.caps_sweep_cursor
    assert cursor is None or cursor < failing
    assert await read_caps(db, failing) != ("business", 5, 5 * 2048 * GIB)

    # Reconcile leaves a sweep that beat recently alone, then resumes it from the cursor.
    now = datetime.now(UTC)
    assert raised.id not in {row[1] for row in await maintenance._unswept_terms(db, now)}
    later = await maintenance._unswept_terms(db, now + timedelta(minutes=11))
    assert (BillingPlan.BUSINESS, raised.id, cursor) in later

    monkeypatch.setattr(reapply, "stage_billing_caps", real_stage)
    answer = await reapply.reapply_caps(
        {}, "BUSINESS", str(raised.id), str(cursor) if cursor else None
    )

    assert answer["status"] == "done"
    await db.refresh(raised)
    assert (raised.caps_reapplied_at is not None, raised.caps_sweep_cursor) == (True, None)
    for env in orgs:
        assert await read_caps(db, env.org_id) == ("business", 5, 5 * 2048 * GIB)


async def test_a_handed_off_sweep_stores_its_cursor_and_its_heartbeat(db, monkeypatch) -> None:
    await _comped_business(db, 3)
    raised = await store_version(
        db,
        BillingPlan.BUSINESS,
        PlanTerms(1500, 5, 500, None, 2048, True),
        created_at=datetime.now(UTC) - timedelta(hours=1),
    )
    monkeypatch.setattr(reapply, "REAPPLY_BATCH", 2)
    monkeypatch.setattr(reapply, "REAPPLY_RUN_SECONDS", -1)
    queued = AsyncMock(return_value=True)
    monkeypatch.setattr(reapply, "queue_caps_reapply", queued)

    answer = await reapply.reapply_caps({}, "BUSINESS", str(raised.id))

    assert answer["status"] == "continued"
    after = queued.await_args.kwargs["after"]
    await db.refresh(raised)
    assert (raised.caps_sweep_cursor, raised.caps_reapplied_at) == (after, None)
    # Old enough to be retried, but the heartbeat says the chain is alive.
    now = datetime.now(UTC)
    assert raised.id not in {row[1] for row in await maintenance._unswept_terms(db, now)}
    later = await maintenance._unswept_terms(db, now + timedelta(minutes=11))
    assert (BillingPlan.BUSINESS, raised.id, after) in later


async def test_a_free_sweep_skips_organizations_a_paid_plan_or_a_comp_holds(db) -> None:
    now = datetime.now(UTC)

    async def org(**fields: Any) -> Any:
        env = await stage_org(db)
        account = await locked_account(db, env.org_id)
        for name, value in fields.items():
            setattr(account, name, value)
        await db.commit()
        return env.org_id

    paid = {"plan": BillingPlan.TEAM, "status": BillingStatus.ACTIVE, "seats": 5}
    free = await org()
    paying = await org(**paid)
    unpaid = await org(**{**paid, "status": BillingStatus.UNPAID})
    comped = await org(comp_plan=BillingPlan.TEAM, comp_seats=5)
    lapsed = await org(
        comp_plan=BillingPlan.TEAM, comp_seats=5, comp_until=now - timedelta(minutes=1)
    )
    short_range = await org(**paid, special_min_seats=1, special_max_seats=10)

    walked: set[Any] = set()
    after = None
    while True:
        batch = await reapply._batch(db, BillingPlan.FREE, after, now)
        walked.update(row.organization_id for row in batch)
        if len(batch) < reapply.REAPPLY_BATCH:
            break
        after = batch[-1].organization_id

    assert {free, unpaid, lapsed, short_range} <= walked
    assert not {paying, comped} & walked


async def test_only_a_version_that_raises_a_cap_queues_a_sweep(db) -> None:
    operator = await stage_operator(db)
    book = await load_terms_book(db)
    current = book.current_terms(BillingPlan.TEAM)
    if current.id is not None:
        settled = await db.get(BillingPlanTerms, current.id)
        settled.caps_reapplied_at = datetime.now(UTC)
        await db.commit()
    operations = PlatformTermsOperations(
        db, AsyncMock(side_effect=lambda *_: f"price_itterms_pub_{generate_id().hex[-10:]}")
    )
    queue = platform_terms.queue_caps_reapply

    async def publish(terms: PlanTerms) -> BillingPlanTerms:
        summary = await operations.publish(
            actor_user_id=operator.id, plan=BillingPlan.TEAM, terms=terms, note="terms"
        )
        return await db.get(BillingPlanTerms, summary.current.version.id, populate_existing=True)

    base = current.terms
    for no_raise in (
        replace(base, unit_amount=(base.unit_amount or 0) + 100),
        replace(base, max_seats=(base.max_seats or 0) + 30),
    ):
        stored = await publish(no_raise)
        assert stored.caps_reapplied_at is not None
    queue.assert_not_awaited()

    raised = await publish(replace(base, storage_gib=base.storage_gib + 50))
    assert raised.caps_reapplied_at is None
    queue.assert_awaited_once_with(BillingPlan.TEAM, raised.id)

    # A cut published before that sweep finished takes the sweep over.
    cut = await publish(base)
    assert cut.caps_reapplied_at is None
    assert queue.await_args.args == (BillingPlan.TEAM, cut.id)


async def test_the_plans_summary_counts_older_pins_and_prices_behind(db) -> None:
    operator = await stage_operator(db)
    book = await load_terms_book(db)
    old_team = book.current_terms(BillingPlan.TEAM)
    old_business = book.current_terms(BillingPlan.BUSINESS)
    listed = f"price_itterms_list_{generate_id().hex[-10:]}"
    new_team = await store_version(db, BillingPlan.TEAM, old_team.terms, stripe_price_id=listed)
    await store_version(db, BillingPlan.BUSINESS, old_business.terms)
    operations = PlatformTermsOperations(db, AsyncMock())

    async def counts() -> dict[BillingPlan, tuple[int, int]]:
        summaries = await operations.list_plan_terms(actor_user_id=operator.id)
        return {
            summary.spec.plan: (summary.pinned_older_count, summary.price_behind_count)
            for summary in summaries
        }

    async def org(**fields: Any) -> Any:
        env = await stage_org(db)
        account = await locked_account(db, env.org_id)
        for name, value in fields.items():
            setattr(account, name, value)
        await db.commit()
        return env.org_id

    before = await counts()
    live = {
        "plan": BillingPlan.TEAM,
        "status": BillingStatus.ACTIVE,
        "seats": 5,
        "stripe_price_id": f"price_itterms_old_{generate_id().hex[-10:]}",
    }
    await org(
        **live,
        stripe_subscription_id=f"sub_itterms_{generate_id().hex[-10:]}",
        terms_id=old_team.id,
    )
    # Both sides on an older Team version count the organization once.
    await org(
        terms_id=old_team.id,
        comp_plan=BillingPlan.TEAM,
        comp_seats=5,
        comp_terms_id=old_team.id,
    )
    await org(comp_plan=BillingPlan.BUSINESS, comp_seats=5, comp_terms_id=old_business.id)
    await org(
        comp_plan=BillingPlan.BUSINESS,
        comp_seats=5,
        comp_terms_id=old_business.id,
        comp_until=datetime.now(UTC) - timedelta(minutes=1),
    )
    deleted = await org(
        **live,
        stripe_subscription_id=f"sub_itterms_{generate_id().hex[-10:]}",
        terms_id=old_team.id,
    )
    gone = await db.get(Organization, deleted)
    gone.deleted_at = datetime.now(UTC)
    await db.commit()

    after = await counts()

    assert after[BillingPlan.TEAM][0] - before[BillingPlan.TEAM][0] == 2
    assert after[BillingPlan.TEAM][1] - before[BillingPlan.TEAM][1] == 1
    assert after[BillingPlan.BUSINESS][0] - before[BillingPlan.BUSINESS][0] == 1
    summaries = {s.spec.plan: s for s in await operations.list_plan_terms(actor_user_id=operator.id)}
    team = summaries[BillingPlan.TEAM]
    assert team.current.version.id == new_team.id
    versions = [entry.version.version for entry in team.history]
    assert versions == sorted(versions, reverse=True)
    assert versions[0] - versions[-1] == len(versions) - 1


async def test_the_plans_summary_reads_pins_and_live_subscriptions_through_partial_indexes(
    db,
) -> None:
    rows = await db.execute(
        text(
            "SELECT index.relname, attribute.attname, pg_get_expr(entry.indpred, entry.indrelid)"
            " FROM pg_index entry"
            " JOIN pg_class index ON index.oid = entry.indexrelid"
            " JOIN pg_class owner ON owner.oid = entry.indrelid"
            " JOIN pg_attribute attribute ON attribute.attrelid = owner.oid"
            "  AND attribute.attnum = ANY(entry.indkey)"
            " WHERE owner.relname = 'billing_accounts'"
        )
    )
    indexes = {row[0]: (row[1], row[2]) for row in rows}

    assert indexes["ix_billing_accounts_terms_id"] == ("terms_id", "(terms_id IS NOT NULL)")
    assert indexes["ix_billing_accounts_comp_terms_id"] == (
        "comp_terms_id",
        "(comp_terms_id IS NOT NULL)",
    )
    assert indexes["ix_billing_accounts_live_plan"] == (
        "plan",
        "(stripe_subscription_id IS NOT NULL)",
    )
