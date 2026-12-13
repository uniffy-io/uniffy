"""Organization prices, custom prices, price moves and paid publishes against PostgreSQL; every
case is rolled back, see `billing_world`. Stripe is the in-memory fake.
"""

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest
import pytest_asyncio
from sqlalchemy import func, select

from uniffy.core.audit.actions import Action
from uniffy.core.models.audit.event import AuditEvent
from uniffy.core.models.billing import BillingCustomPrice, BillingPlan, BillingPlanTerms
from uniffy.core.types import generate_id
from uniffy.domains.billing.catalog import BILLING_CATALOG, GIB
from uniffy.domains.billing.errors import BillingProviderUnavailableError
from uniffy.domains.billing.jobs import checkout as checkout_jobs
from uniffy.domains.billing.jobs import maintenance
from uniffy.domains.billing.jobs import prices as price_jobs
from uniffy.domains.billing.platform import prices as platform_prices
from uniffy.domains.billing.platform import terms as platform_terms
from uniffy.domains.billing.platform.prices import PlatformPriceOperations, PriceCalls, PriceMove
from uniffy.domains.billing.platform.terms import PlatformTermsOperations
from uniffy.domains.billing.prices import OrganizationPrice, load_organization_prices
from uniffy.domains.billing.sync import SyncSource, stage_subscription
from uniffy.domains.billing.terms import load_terms_book, stage_terms_price_id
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
from uniffy.tests.unit.billing.fakes import FakeStripe, billing_config

pytestmark = [pytest.mark.asyncio(loop_scope="session"), pytest.mark.usefixtures("billing_on")]

TEAM = BILLING_CATALOG.plan(BillingPlan.TEAM).defaults
BUSINESS = BILLING_CATALOG.plan(BillingPlan.BUSINESS).defaults
REASON = "design partner"


@pytest_asyncio.fixture(loop_scope="session")
async def db(database, monkeypatch):
    async with rolled_back_session() as session:
        monkeypatch.setattr(price_jobs, "open_session", same_session(session))
        monkeypatch.setattr(maintenance, "open_session", same_session(session))
        monkeypatch.setattr(platform_terms, "queue_caps_reapply", AsyncMock())
        yield session


def _price_id(label: str) -> str:
    return f"price_itprices_{label}_{generate_id().hex[-10:]}"


def _price(price_id: str, unit_amount: int, *, lookup_key: str | None = None) -> dict[str, Any]:
    price: dict[str, Any] = {
        "id": price_id,
        "unit_amount": unit_amount,
        "metadata": {"uniffy_plan": "TEAM"},
    }
    if lookup_key is not None:
        price["lookup_key"] = lookup_key
    return price


async def _subscribed(
    session, organization_id, price: dict[str, Any], *, status: str = "active"
) -> dict[str, Any]:
    """Applies a Team subscription on `price` the way a webhook would."""
    account = await locked_account(session, organization_id)
    account.stripe_customer_id = f"cus_itprices_{generate_id().hex[-10:]}"
    payload = subscription_payload(account.stripe_customer_id, price, 5)
    payload["status"] = status
    await stage_subscription(session, account, payload, datetime.now(UTC), source=SyncSource.WEBHOOK)
    await session.commit()
    return payload


async def _custom_price(session, organization_id, unit_amount: int) -> BillingCustomPrice:
    row = BillingCustomPrice(
        organization_id=organization_id,
        plan=BillingPlan.TEAM,
        unit_amount=unit_amount,
        stripe_price_id=_price_id("custom"),
    )
    session.add(row)
    await session.commit()
    return row


async def _audit(session, action: str, organization_id, *, platform: bool) -> AuditEvent | None:
    query = select(AuditEvent).where(AuditEvent.action == action)
    if platform:
        query = query.where(
            AuditEvent.organization_id.is_(None), AuditEvent.resource_id == organization_id
        )
    else:
        query = query.where(AuditEvent.organization_id == organization_id)
    return await session.scalar(query.order_by(AuditEvent.created_at.desc()).limit(1))


def _calls(**overrides: Any) -> PriceCalls:
    values: dict[str, Any] = {
        "create_custom_price": AsyncMock(side_effect=lambda *_: _price_id("created")),
        "move_price": AsyncMock(return_value=True),
        "queue_price_move": AsyncMock(return_value=True),
        "close_stale_checkout": AsyncMock(),
    }
    values.update(overrides)
    return PriceCalls(**values)


async def test_an_organization_buys_at_its_custom_price_else_the_current_version(db) -> None:
    env = await stage_org(db)
    listed = _price_id("team_list")
    await store_version(db, BillingPlan.TEAM, TEAM, stripe_price_id=listed)
    await store_version(db, BillingPlan.BUSINESS, BUSINESS)

    prices = await load_organization_prices(db, env.org_id)

    assert prices[BillingPlan.TEAM] == OrganizationPrice(
        BillingPlan.TEAM, listed, TEAM.unit_amount or 0, "eur", custom=False
    )
    # The current Business version has no Stripe price yet, so Business is not on sale.
    assert BillingPlan.BUSINESS not in prices

    custom = await _custom_price(db, env.org_id, 450)
    prices = await load_organization_prices(db, env.org_id)

    assert prices[BillingPlan.TEAM] == OrganizationPrice(
        BillingPlan.TEAM, custom.stripe_price_id, 450, "eur", custom=True
    )
    assert (await load_organization_prices(db, None))[BillingPlan.TEAM].price_id == listed


async def test_a_custom_price_is_stored_audited_and_the_live_subscription_moved(db) -> None:
    operator = await stage_operator(db)
    env = await stage_org(db)
    await store_version(db, BillingPlan.TEAM, TEAM, stripe_price_id=_price_id("team_list"))
    await _subscribed(db, env.org_id, _price("price_itprices_old", 700))
    calls = _calls()
    operations = PlatformPriceOperations(db, calls)

    row = await operations.set_custom_price(
        actor_user_id=operator.id,
        organization_id=env.org_id,
        plan=BillingPlan.TEAM,
        unit_amount=500,
        reason=REASON,
    )

    assert [(price.plan, price.unit_amount) for price in row.custom_prices] == [
        (BillingPlan.TEAM, 500)
    ]
    # The move is the fake's, so the subscription still pays its old price.
    assert row.price_behind is True
    stored = await db.scalar(
        select(BillingCustomPrice).where(BillingCustomPrice.organization_id == env.org_id)
    )
    calls.move_price.assert_awaited_once_with(
        PriceMove(
            organization_id=env.org_id,
            actor_user_id=operator.id,
            reason=REASON,
            apply_current_terms=False,
            expected_price_id=stored.stripe_price_id,
            expected_terms_id=None,
        )
    )
    tenant = await _audit(db, Action.BILLING_CUSTOM_PRICE_SET, env.org_id, platform=False)
    platform = await _audit(db, Action.SYSTEM_BILLING_CUSTOM_PRICE_SET, env.org_id, platform=True)
    assert tenant.details == {"plan": "team", "unit_amount": 500, "previous_unit_amount": None}
    assert platform.details == {**tenant.details, "reason": REASON}

    await operations.set_custom_price(
        actor_user_id=operator.id,
        organization_id=env.org_id,
        plan=BillingPlan.TEAM,
        unit_amount=500,
        reason=REASON,
    )
    assert calls.create_custom_price.await_count == 1, "the same amount needs no new price"

    await operations.set_custom_price(
        actor_user_id=operator.id,
        organization_id=env.org_id,
        plan=BillingPlan.TEAM,
        unit_amount=550,
        reason=REASON,
    )
    stored = (
        await db.scalars(
            select(BillingCustomPrice).where(BillingCustomPrice.organization_id == env.org_id)
        )
    ).all()
    assert [row.unit_amount for row in stored] == [550]
    tenant = await _audit(db, Action.BILLING_CUSTOM_PRICE_SET, env.org_id, platform=False)
    assert tenant.details["previous_unit_amount"] == 500

    row = await operations.clear_custom_price(
        actor_user_id=operator.id, organization_id=env.org_id, plan=BillingPlan.TEAM, reason="end"
    )

    assert row.custom_prices == ()
    cleared = await _audit(db, Action.BILLING_CUSTOM_PRICE_CLEARED, env.org_id, platform=False)
    assert cleared.details == {"plan": "team", "unit_amount": 550}
    assert calls.move_price.await_count == 4


async def _behind_a_cut(session, monkeypatch) -> tuple[Any, FakeStripe, str, BillingPlanTerms]:
    """A Team subscriber on an old price, then a version that cuts storage with its own price;
    the Stripe fake answers the move with the subscription on that price.
    """
    env = await stage_org(session)
    old = _price(_price_id("old"), 700, lookup_key="uniffy_team_monthly")
    current = await _subscribed(session, env.org_id, old)
    new_price = _price_id("team_cut")
    cut = await store_version(
        session, BillingPlan.TEAM, replace(TEAM, storage_gib=200), stripe_price_id=new_price
    )
    stripe = FakeStripe()
    stripe.retrieve_subscription.return_value = current
    moved = subscription_payload(current["customer"], _price(new_price, TEAM.unit_amount or 0), 5)
    moved["id"] = current["id"]
    moved["items"]["data"][0]["id"] = current["items"]["data"][0]["id"]
    stripe.update_subscription.return_value = moved
    monkeypatch.setattr(price_jobs, "stripe_client", MagicMock(return_value=stripe))
    return env, stripe, new_price, cut


async def test_a_move_puts_the_subscription_on_the_current_price_and_keeps_its_limits(
    db, monkeypatch
) -> None:
    operator = await stage_operator(db)
    env, stripe, new_price, _cut = await _behind_a_cut(db, monkeypatch)
    account = await locked_account(db, env.org_id)
    pinned = account.terms_id
    held = (await load_terms_book(db, [account])).pinned(pinned, BillingPlan.TEAM).terms
    changed_before = await _count(db, Action.BILLING_SUBSCRIPTION_CHANGED, env.org_id)

    answer = await price_jobs.move_price(
        billing_config(),
        env.org_id,
        operator.id,
        REASON,
        apply_current_terms=False,
        expected_price_id=new_price,
        expected_terms_id=None,
    )

    assert answer == {"moved": True}
    assert stripe.update_subscription.await_args.args[1]["proration_behavior"] == "none"
    account = await locked_account(db, env.org_id)
    assert (account.stripe_price_id, account.terms_id) == (new_price, pinned)
    assert held.storage_gib > 200
    assert await read_caps(db, env.org_id) == ("team", 5, 5 * held.storage_gib * GIB)
    tenant = await _audit(db, Action.BILLING_PRICE_MOVED, env.org_id, platform=False)
    platform = await _audit(db, Action.SYSTEM_BILLING_PRICE_MOVED, env.org_id, platform=True)
    assert tenant.actor_user_id == operator.id
    assert "reason" not in tenant.details
    assert "applied_current_terms" not in tenant.details
    assert platform.details == {**tenant.details, "reason": REASON}
    # The move is recorded once, as the operator's, not again as a plain subscription change.
    assert await _count(db, Action.BILLING_SUBSCRIPTION_CHANGED, env.org_id) == changed_before


async def test_a_move_applying_the_current_terms_cuts_the_limits_at_once(db, monkeypatch) -> None:
    operator = await stage_operator(db)
    env, _stripe, new_price, cut = await _behind_a_cut(db, monkeypatch)
    account = await locked_account(db, env.org_id)
    previous = (await load_terms_book(db, [account])).version_number(account.terms_id)

    answer = await price_jobs.move_price(
        billing_config(),
        env.org_id,
        operator.id,
        REASON,
        apply_current_terms=True,
        expected_price_id=new_price,
        expected_terms_id=cut.id,
    )

    assert answer == {"moved": True}
    account = await locked_account(db, env.org_id)
    assert (account.stripe_price_id, account.terms_id) == (new_price, cut.id)
    assert await read_caps(db, env.org_id) == ("team", 5, 5 * 200 * GIB)
    assert account.applied_storage_quota_bytes == 5 * 200 * GIB
    tenant = await _audit(db, Action.BILLING_PRICE_MOVED, env.org_id, platform=False)
    assert (
        tenant.details["applied_current_terms"],
        tenant.details["previous_terms_version"],
        tenant.details["terms_version"],
    ) == (True, previous, cut.version)


async def test_the_current_terms_apply_to_a_subscription_already_on_its_price(
    db, monkeypatch
) -> None:
    operator = await stage_operator(db)
    env, stripe, new_price, cut = await _behind_a_cut(db, monkeypatch)
    await price_jobs.move_price(
        billing_config(),
        env.org_id,
        operator.id,
        REASON,
        apply_current_terms=False,
        expected_price_id=new_price,
        expected_terms_id=None,
    )
    stripe.retrieve_subscription.return_value = stripe.update_subscription.return_value
    stripe.update_subscription.reset_mock()

    answer = await price_jobs.move_price(
        billing_config(),
        env.org_id,
        operator.id,
        "new limits",
        apply_current_terms=True,
        expected_price_id=new_price,
        expected_terms_id=cut.id,
    )

    assert answer == {"moved": False}
    stripe.update_subscription.assert_not_awaited()
    account = await locked_account(db, env.org_id)
    assert (account.stripe_price_id, account.terms_id) == (new_price, cut.id)
    assert await read_caps(db, env.org_id) == ("team", 5, 5 * 200 * GIB)
    platform = await _audit(db, Action.SYSTEM_BILLING_PRICE_MOVED, env.org_id, platform=True)
    assert platform.details["reason"] == "new limits"
    assert platform.details["applied_current_terms"] is True


async def test_a_move_confirmed_before_the_price_changed_is_skipped(db, monkeypatch) -> None:
    operator = await stage_operator(db)
    env, stripe, new_price, _cut = await _behind_a_cut(db, monkeypatch)
    # Between the confirm and the job, an operator set a custom price for the organization.
    await _custom_price(db, env.org_id, 450)
    moved_before = await _count(db, Action.BILLING_PRICE_MOVED, env.org_id)

    answer = await price_jobs.move_price(
        billing_config(),
        env.org_id,
        operator.id,
        REASON,
        apply_current_terms=False,
        expected_price_id=new_price,
        expected_terms_id=None,
    )

    assert answer == {"moved": False}
    stripe.update_subscription.assert_not_awaited()
    account = await locked_account(db, env.org_id)
    assert account.stripe_price_id != new_price
    assert await _count(db, Action.BILLING_PRICE_MOVED, env.org_id) == moved_before


async def test_a_new_custom_price_closes_an_open_checkout_at_the_old_one(db, monkeypatch) -> None:
    operator = await stage_operator(db)
    env = await stage_org(db)
    listed = _price_id("team_list")
    await store_version(db, BillingPlan.TEAM, TEAM, stripe_price_id=listed)
    account = await locked_account(db, env.org_id)
    account.stripe_customer_id = f"cus_itprices_{generate_id().hex[-10:]}"
    account.pending_checkout_session_id = f"cs_itprices_{generate_id().hex[-10:]}"
    account.pending_checkout_expires_at = datetime.now(UTC) + timedelta(minutes=30)
    pending = account.pending_checkout_session_id
    await db.commit()
    calls = _calls()

    await PlatformPriceOperations(db, calls).set_custom_price(
        actor_user_id=operator.id,
        organization_id=env.org_id,
        plan=BillingPlan.TEAM,
        unit_amount=450,
        reason=REASON,
    )

    calls.close_stale_checkout.assert_awaited_once_with(env.org_id, BillingPlan.TEAM)
    stripe = FakeStripe()
    stripe.retrieve_checkout_session.return_value = {
        "id": pending,
        "status": "open",
        "metadata": {"plan": "TEAM", "price": listed, "seats": "5"},
    }
    monkeypatch.setattr(checkout_jobs, "open_session", same_session(db))
    monkeypatch.setattr(checkout_jobs, "stripe_client", MagicMock(return_value=stripe))

    answer = await checkout_jobs.close_stale_checkout(billing_config(), env.org_id, BillingPlan.TEAM)

    assert answer == {"closed": True}
    assert stripe.expire_checkout_session.await_args.args[0] == pending
    account = await locked_account(db, env.org_id)
    assert (account.pending_checkout_session_id, account.pending_checkout_expires_at) == (
        None,
        None,
    )


async def test_moving_a_plan_queues_only_subscriptions_behind_their_organization_s_price(
    db, monkeypatch
) -> None:
    operator = await stage_operator(db)
    listed = _price_id("team_list")
    await store_version(db, BillingPlan.TEAM, TEAM, stripe_price_id=listed)
    behind = await stage_org(db)
    await _subscribed(db, behind.org_id, _price("price_itprices_old_a", 700))
    on_price = await stage_org(db)
    await _subscribed(db, on_price.org_id, _price(listed, 700))
    custom = await stage_org(db)
    await _subscribed(db, custom.org_id, _price(listed, 700))
    custom_price = await _custom_price(db, custom.org_id, 400)
    ended = await stage_org(db)
    await _subscribed(db, ended.org_id, _price("price_itprices_old_b", 700), status="canceled")
    monkeypatch.setattr(platform_prices, "MOVE_ALL_BATCH", 2)
    calls = _calls()

    queued = await PlatformPriceOperations(db, calls).move_all_to_current_price(
        actor_user_id=operator.id, plan=BillingPlan.TEAM, reason="spring prices"
    )

    moves = {
        call.args[0].organization_id: call.args[0] for call in calls.queue_price_move.await_args_list
    }
    assert {behind.org_id, custom.org_id} <= set(moves)
    assert not {on_price.org_id, ended.org_id} & set(moves)
    assert len(moves) == calls.queue_price_move.await_count == queued
    # Each move carries the price its organization should pay as of this confirm.
    assert moves[behind.org_id].expected_price_id == listed
    assert moves[custom.org_id].expected_price_id == custom_price.stripe_price_id
    summary = await db.scalar(
        select(AuditEvent)
        .where(AuditEvent.action == Action.SYSTEM_BILLING_PRICE_MOVES_QUEUED)
        .order_by(AuditEvent.created_at.desc())
        .limit(1)
    )
    assert summary.details == {
        "plan": "team",
        "queued": queued,
        "apply_current_terms": False,
        "reason": "spring prices",
    }
    assert {(move.apply_current_terms, move.expected_terms_id) for move in moves.values()} == {
        (False, None)
    }


async def test_a_paid_publish_stores_nothing_when_stripe_refuses_the_price(db) -> None:
    operator = await stage_operator(db)
    before = await db.scalar(select(func.count()).select_from(BillingPlanTerms))
    refused = AsyncMock(side_effect=BillingProviderUnavailableError())

    with pytest.raises(BillingProviderUnavailableError):
        await PlatformTermsOperations(db, refused).publish(
            actor_user_id=operator.id, plan=BillingPlan.TEAM, terms=TEAM, note="same terms"
        )

    refused.assert_awaited_once()
    assert await db.scalar(select(func.count()).select_from(BillingPlanTerms)) == before
    platform_terms.queue_caps_reapply.assert_not_awaited()


async def test_the_price_sync_fills_only_the_current_version_at_its_own_amount(
    db, monkeypatch
) -> None:
    older = await store_version(db, BillingPlan.TEAM, TEAM)
    first = _price_id("lookup_a")

    assert not await stage_terms_price_id(db, BillingPlan.TEAM, price_id=first, unit_amount=900)
    assert await stage_terms_price_id(db, BillingPlan.TEAM, price_id=first, unit_amount=700)

    current = await store_version(db, BillingPlan.TEAM, TEAM)
    # A price another version holds is never recorded twice.
    assert not await stage_terms_price_id(db, BillingPlan.TEAM, price_id=first, unit_amount=700)
    listed = _price_id("lookup_b")
    stripe = FakeStripe()
    stripe.list_prices.return_value = [
        {
            "id": listed,
            "lookup_key": "uniffy_team_monthly",
            "active": True,
            "type": "recurring",
            "currency": "eur",
            "unit_amount": 700,
            "recurring": {"interval": "month", "interval_count": 1, "usage_type": "licensed"},
        }
    ]
    monkeypatch.setattr(maintenance, "stripe_client", MagicMock(return_value=stripe))

    answer = await maintenance.sync_billing_prices({})

    assert answer["status"] == "synced"
    assert "uniffy_team_monthly" in stripe.list_prices.await_args.args[0]
    await db.refresh(older)
    await db.refresh(current)
    assert (older.stripe_price_id, current.stripe_price_id) == (first, listed)


async def _count(session, action: str, organization_id) -> int:
    return int(
        await session.scalar(
            select(func.count())
            .select_from(AuditEvent)
            .where(AuditEvent.action == action, AuditEvent.organization_id == organization_id)
        )
        or 0
    )
