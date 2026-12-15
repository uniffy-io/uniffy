"""Stripe redeliveries store one event row, and a replayed subscription changes caps and audit once."""

import hashlib
import hmac
import time
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, MagicMock

import httpx2 as httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI
from sqlalchemy import and_, delete, func, select, text

from uniffy.core.audit.actions import Action
from uniffy.core.jobs import JobEnqueueOutcome, JobEnqueueResult
from uniffy.core.json_codec import dumps_bytes
from uniffy.core.models.audit.event import AuditEvent
from uniffy.core.models.billing import BillingAccount, BillingEvent, BillingPlan, BillingStatus
from uniffy.core.models.files.storage_quota import StorageQuota
from uniffy.core.models.login.organization import Organization
from uniffy.core.types import generate_id
from uniffy.domains.billing import routes
from uniffy.domains.billing.accounts import stage_billing_account
from uniffy.domains.billing.catalog import GIB
from uniffy.domains.billing.jobs import events
from uniffy.domains.billing.jobs.maintenance import _due_events, _lapsed_comps
from uniffy.domains.billing.routes import _Envelope, _store, create_billing_router
from uniffy.domains.billing.sync import SyncSource, stage_subscription
from uniffy.tests.billing_settings import TEST_WEBHOOK_SECRET
from uniffy.tests.integration.internal.database.billing_world import (
    locked_account,
    rolled_back_session,
    stage_org,
)
from uniffy.tests.integration.internal.database.conftest import seed_env, teardown_env

pytestmark = [pytest.mark.asyncio(loop_scope="session"), pytest.mark.usefixtures("billing_on")]

WEBHOOK = "/billing/stripe/webhook"
CUSTOMER_EMAIL = "owner@customer.example"


@pytest_asyncio.fixture(loop_scope="session")
async def billing_env(session):
    seeded = await seed_env(session)
    try:
        yield seeded
    finally:
        await session.rollback()
        for model in (BillingAccount, StorageQuota):
            await session.execute(delete(model).where(model.organization_id == seeded.org_id))
        await session.execute(text("SET LOCAL uniffy.audit_maintenance = 'on'"))
        await session.execute(
            delete(AuditEvent).where(
                and_(AuditEvent.organization_id.is_(None), AuditEvent.resource_id == seeded.org_id)
            )
        )
        await session.commit()
        await teardown_env(session, seeded)


def _subscription(customer_id: str, *, seats: int) -> dict:
    period_end = int((datetime.now(UTC) + timedelta(days=30)).timestamp())
    return {
        "id": f"sub_{generate_id().hex[:12]}",
        "customer": customer_id,
        "status": "active",
        "cancel_at_period_end": False,
        "items": {
            "data": [
                {
                    "id": "si_1",
                    "quantity": seats,
                    "current_period_end": period_end,
                    "price": {"id": "price_team", "lookup_key": "uniffy_team_monthly"},
                }
            ]
        },
    }


async def _audit_count(session, organization_id, action: str) -> int:
    return await session.scalar(
        select(func.count())
        .select_from(AuditEvent)
        .where(AuditEvent.resource_id == organization_id, AuditEvent.action == action)
    )


async def test_a_redelivered_event_is_stored_once(session, database) -> None:
    envelope = _Envelope(
        event_id=f"evt_{generate_id().hex}",
        type="customer.subscription.updated",
        object_id="sub_redelivered",
    )
    try:
        first = await _store(envelope)
        second = await _store(envelope)

        rows = await session.scalar(
            select(func.count())
            .select_from(BillingEvent)
            .where(BillingEvent.stripe_event_id == envelope.event_id)
        )
        assert first is not None
        assert second is None
        assert rows == 1
    finally:
        await session.rollback()
        await session.execute(
            delete(BillingEvent).where(BillingEvent.stripe_event_id == envelope.event_id)
        )
        await session.commit()


async def test_the_webhook_stores_a_redelivery_once_and_keeps_only_identifiers(
    session, database, monkeypatch
) -> None:
    event_id = f"evt_{generate_id().hex}"
    body = dumps_bytes({
        "id": event_id,
        "type": "customer.subscription.updated",
        "data": {"object": {"id": "sub_webhook", "customer_email": CUSTOMER_EMAIL}},
    })
    timestamp = int(time.time())
    digest = hmac.new(
        TEST_WEBHOOK_SECRET.encode(), f"{timestamp}.".encode() + body, hashlib.sha256
    ).hexdigest()
    headers = {"stripe-signature": f"t={timestamp},v1={digest}"}
    enqueue = AsyncMock(
        return_value=JobEnqueueResult(job=MagicMock(), outcome=JobEnqueueOutcome.ENQUEUED)
    )
    monkeypatch.setattr(routes, "enqueue_job_reconnecting", enqueue)
    app = FastAPI()
    app.include_router(create_billing_router())
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://billing.test"
        ) as client:
            answers = [
                (await client.post(WEBHOOK, content=body, headers=headers)).status_code
                for _ in range(2)
            ]

        rows = (
            await session.scalars(
                select(BillingEvent)
                .where(BillingEvent.stripe_event_id == event_id)
                .execution_options(populate_existing=True)
            )
        ).all()
        assert answers == [200, 200]
        assert len(rows) == 1
        stored = rows[0]
        assert (stored.type, stored.stripe_object_id, stored.processed_at, stored.attempts) == (
            "customer.subscription.updated",
            "sub_webhook",
            None,
            0,
        )
        # The payload, with its customer details, is never kept.
        assert CUSTOMER_EMAIL not in repr(stored.model_dump())
        # The redelivery queued nothing.
        enqueue.assert_awaited_once()
        assert enqueue.await_args.kwargs["billing_event_id"] == str(stored.id)
    finally:
        await session.rollback()
        await session.execute(delete(BillingEvent).where(BillingEvent.stripe_event_id == event_id))
        await session.commit()


async def test_a_replayed_subscription_writes_caps_and_audit_once(session, billing_env) -> None:
    org_id = billing_env.org_id
    customer_id = f"cus_{generate_id().hex[:14]}"
    subscription = _subscription(customer_id, seats=7)
    now = datetime.now(UTC)

    for _ in range(2):
        account = await stage_billing_account(session, org_id)
        account.stripe_customer_id = customer_id
        await stage_subscription(session, account, subscription, now, source=SyncSource.WEBHOOK)
        await session.commit()

    account = await session.scalar(
        select(BillingAccount)
        .where(BillingAccount.organization_id == org_id)
        .execution_options(populate_existing=True)
    )
    organization = await session.scalar(
        select(Organization)
        .where(Organization.id == org_id)
        .execution_options(populate_existing=True)
    )
    quota = await session.scalar(
        select(StorageQuota)
        .where(StorageQuota.organization_id == org_id)
        .execution_options(populate_existing=True)
    )
    assert (account.plan, account.status, account.seats) == (
        BillingPlan.TEAM,
        BillingStatus.ACTIVE,
        7,
    )
    assert (organization.plan, organization.max_members) == ("team", 7)
    assert (quota.org_quota_bytes, quota.enforce) == (7 * 250 * GIB, True)
    assert await _audit_count(session, org_id, Action.BILLING_SUBSCRIPTION_CHANGED) == 1
    assert await _audit_count(session, org_id, Action.SYSTEM_BILLING_SUBSCRIPTION_CHANGED) == 1


async def test_a_change_waiting_for_payment_lives_on_the_row_until_stripe_settles_it(
    session, billing_env
) -> None:
    org_id = billing_env.org_id
    customer_id = f"cus_{generate_id().hex[:14]}"
    held = _subscription(customer_id, seats=5)
    item = held["items"]["data"][0]
    expires_at = (datetime.now(UTC) + timedelta(hours=23)).replace(microsecond=0)
    waiting = {
        **held,
        "latest_invoice": "in_wait",
        "pending_update": {
            "expires_at": int(expires_at.timestamp()),
            "subscription_items": [{**item, "quantity": 6}],
        },
    }
    paid = {**held, "items": {"data": [{**item, "quantity": 6}]}}

    async def apply(subscription: dict) -> tuple[BillingAccount, Organization]:
        account = await stage_billing_account(session, org_id)
        account.stripe_customer_id = customer_id
        await stage_subscription(
            session, account, subscription, datetime.now(UTC), source=SyncSource.WEBHOOK
        )
        await session.commit()
        stored = await session.scalar(
            select(BillingAccount)
            .where(BillingAccount.organization_id == org_id)
            .execution_options(populate_existing=True)
        )
        organization = await session.scalar(
            select(Organization)
            .where(Organization.id == org_id)
            .execution_options(populate_existing=True)
        )
        return stored, organization

    await apply(held)
    account, organization = await apply(waiting)
    assert (account.seats, organization.max_members) == (5, 5)
    assert (
        account.pending_change_plan,
        account.pending_change_seats,
        account.pending_change_expires_at,
        account.pending_change_invoice_id,
    ) == (BillingPlan.TEAM, 6, expires_at, "in_wait")

    account, organization = await apply(paid)
    assert (account.seats, organization.max_members) == (6, 6)
    assert (
        account.pending_change_plan,
        account.pending_change_seats,
        account.pending_change_expires_at,
        account.pending_change_invoice_id,
    ) == (None, None, None, None)


async def test_a_failing_event_backs_off_and_the_sweep_takes_due_ones_oldest_first(
    session, database
) -> None:
    # Received under a minute ago, so the live reconcile schedule leaves them alone meanwhile.
    base = datetime.now(UTC)
    rows = [
        BillingEvent(
            stripe_event_id=f"evt_{generate_id().hex}",
            type="customer.subscription.updated",
            stripe_object_id="sub_backoff",
            received_at=base - timedelta(seconds=seconds),
        )
        for seconds in (30, 20, 10)
    ]
    ids = [row.id for row in rows]
    session.add_all(rows)
    await session.commit()
    try:
        oldest, middle, newest = ids
        await events._record_failure(oldest, "unknown_price")
        await events._record_failure(oldest, "unknown_price")

        stored = await session.scalar(
            select(BillingEvent)
            .where(BillingEvent.id == oldest)
            .execution_options(populate_existing=True)
        )
        assert (stored.attempts, stored.last_error_code) == (2, "unknown_price")
        wait = stored.next_attempt_at - base
        assert timedelta(minutes=2) <= wait < timedelta(minutes=2, seconds=30)

        async def due(at: datetime) -> list:
            return [event_id for event_id in await _due_events(session, at) if event_id in ids]

        assert await due(base + timedelta(seconds=90)) == [middle, newest]
        assert await due(base + timedelta(minutes=3)) == [oldest, middle, newest]
    finally:
        await session.rollback()
        await session.execute(delete(BillingEvent).where(BillingEvent.id.in_(ids)))
        await session.commit()


async def test_lapsed_comps_come_in_the_order_they_ended(database) -> None:
    now = datetime.now(UTC)
    async with rolled_back_session() as db:
        ended = {}
        for days in (1, 3, 2):
            env = await stage_org(db)
            account = await locked_account(db, env.org_id)
            account.comp_plan = BillingPlan.TEAM
            account.comp_seats = 5
            account.comp_until = now - timedelta(days=days)
            ended[days] = env.org_id
        running = await stage_org(db)
        account = await locked_account(db, running.org_id)
        account.comp_plan = BillingPlan.TEAM
        account.comp_seats = 5
        account.comp_until = now + timedelta(days=1)
        await db.commit()

        ours = {*ended.values(), running.org_id}
        lapsed = [org_id for org_id in await _lapsed_comps(db, now) if org_id in ours]

        assert lapsed == [ended[3], ended[2], ended[1]]
