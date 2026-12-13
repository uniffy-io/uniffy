"""The checkout card moves once; a second live or another ended subscription is never applied."""

import asyncio
from datetime import UTC, datetime
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest

from uniffy.core.models.billing import BillingAccount, BillingPlan, BillingStatus
from uniffy.core.types import generate_id
from uniffy.domains.billing.jobs import common
from uniffy.domains.billing.jobs.common import Adoption, adopt_subscription, promote_checkout_card
from uniffy.domains.billing.stripe import StripeError
from uniffy.domains.billing.sync import SyncSource
from uniffy.tests.unit.billing.fakes import FakeStripe, fake_session

ORG_ID = generate_id()
NOW = datetime.now(UTC)


def _subscription(
    subscription_id: str = "sub_1",
    *,
    status: str = "active",
    card: str | None = "pm_card",
    managed: bool = False,
) -> dict[str, Any]:
    return {
        "id": subscription_id,
        "customer": "cus_1",
        "status": status,
        "default_payment_method": card,
        "managed_payments": {"enabled": managed},
        "items": {
            "data": [
                {
                    "id": "si_1",
                    "quantity": 2,
                    "price": {"id": "price_team", "lookup_key": "uniffy_team_monthly"},
                }
            ]
        },
    }


def _account(**fields: Any) -> BillingAccount:
    values: dict[str, Any] = {
        "organization_id": ORG_ID,
        "stripe_customer_id": "cus_1",
        "stripe_subscription_id": "sub_1",
        "plan": BillingPlan.TEAM,
        "status": BillingStatus.ACTIVE,
        "seats": 2,
    }
    values.update(fields)
    return BillingAccount(**values)


async def _adopt(stripe: FakeStripe, account: BillingAccount, subscription: dict[str, Any]):
    return await adopt_subscription(
        fake_session(), stripe, account, subscription, NOW, source=SyncSource.WEBHOOK
    )


@pytest.fixture
def apply() -> Any:
    with patch.object(common, "stage_subscription", AsyncMock(return_value=True)) as applied:
        yield applied


class TestCheckoutCard:
    async def test_the_checkout_card_becomes_the_customer_default(self) -> None:
        stripe = FakeStripe()

        await promote_checkout_card(stripe, _subscription())

        customer_id, form = stripe.update_customer.await_args.args
        assert (customer_id, form) == (
            "cus_1",
            {"invoice_settings": {"default_payment_method": "pm_card"}},
        )
        subscription_id, cleared = stripe.update_subscription.await_args.args
        assert (subscription_id, cleared) == ("sub_1", {"default_payment_method": ""})
        # The confirm call and the webhook both get here; the second is a replay.
        assert "pm_card" in stripe.update_customer.await_args.kwargs["idempotency_key"]

    @pytest.mark.parametrize(
        "subscription",
        [
            _subscription(card=None),
            # A first payment may still be confirming with that card.
            _subscription(status="incomplete"),
            # Stripe refuses to move it while Link is the merchant of record.
            _subscription(managed=True),
        ],
        ids=["no_card", "incomplete", "managed_payments"],
    )
    async def test_the_card_stays_where_it_is(self, subscription: dict[str, Any]) -> None:
        stripe = FakeStripe()

        await promote_checkout_card(stripe, subscription)

        stripe.update_customer.assert_not_awaited()
        stripe.update_subscription.assert_not_awaited()

    async def test_a_refused_move_is_logged_not_raised(self) -> None:
        stripe = FakeStripe()
        stripe.update_customer.side_effect = StripeError(400, "invalid_request_error", None)

        await promote_checkout_card(stripe, _subscription())

        stripe.update_subscription.assert_not_awaited()

    async def test_a_slow_move_is_abandoned_not_raised(self) -> None:
        stripe = FakeStripe()

        async def hang(*_args: Any, **_kwargs: Any) -> None:
            await asyncio.sleep(1)

        stripe.update_customer.side_effect = hang

        with patch.object(common, "PROMOTE_CARD_TIMEOUT_SECONDS", 0.01):
            await promote_checkout_card(stripe, _subscription())

        stripe.update_subscription.assert_not_awaited()

    async def test_later_events_leave_the_owners_card_choice_alone(self, apply) -> None:
        # The owner picked another default in the portal since; a renewal must not undo it.
        stripe = FakeStripe()

        assert await _adopt(stripe, _account(), _subscription()) is Adoption.APPLIED

        stripe.update_customer.assert_not_awaited()
        stripe.update_subscription.assert_not_awaited()


class TestSecondSubscription:
    async def test_a_second_live_one_is_reported_and_not_applied(self) -> None:
        stripe = FakeStripe()
        stripe.retrieve_subscription.return_value = _subscription("sub_held")
        account = _account(stripe_subscription_id="sub_held")

        with patch.object(common, "stage_subscription", AsyncMock(return_value=False)) as apply:
            adoption = await _adopt(stripe, account, _subscription("sub_second"))

        assert adoption is Adoption.DUPLICATE
        # Only the held one was refreshed; the second never changes the plan.
        assert [call.args[2]["id"] for call in apply.await_args_list] == ["sub_held"]

    async def test_the_survivor_is_adopted_once_the_held_one_ends(self, apply) -> None:
        stripe = FakeStripe()
        stripe.retrieve_subscription.return_value = _subscription("sub_held", status="canceled")
        account = _account(stripe_subscription_id="sub_held")

        async def refreshed(_session, held, subscription, *_args: Any, **_kwargs: Any) -> bool:
            held.status = BillingStatus(subscription["status"].upper())
            held.stripe_subscription_id = subscription["id"]
            return True

        apply.side_effect = refreshed

        adoption = await _adopt(stripe, account, _subscription("sub_second"))

        assert adoption is Adoption.APPLIED
        assert account.stripe_subscription_id == "sub_second"


class TestEndedSubscription:
    @pytest.mark.parametrize(
        "held_status", [BillingStatus.CANCELED, BillingStatus.ACTIVE], ids=["ended", "live"]
    )
    async def test_another_ended_one_never_replaces_the_held_one(
        self, apply, held_status: BillingStatus
    ) -> None:
        # A resent event for an older, canceled subscription.
        stripe = FakeStripe()
        account = _account(stripe_subscription_id="sub_held", status=held_status)

        adoption = await _adopt(stripe, account, _subscription("sub_old", status="canceled"))

        assert adoption is Adoption.STALE
        apply.assert_not_awaited()
        stripe.retrieve_subscription.assert_not_awaited()
        assert account.stripe_subscription_id == "sub_held"

    async def test_a_live_one_replaces_an_ended_held_one(self, apply) -> None:
        stripe = FakeStripe()
        account = _account(stripe_subscription_id="sub_held", status=BillingStatus.CANCELED)

        adoption = await _adopt(stripe, account, _subscription("sub_new"))

        assert adoption is Adoption.APPLIED
        assert apply.await_args.args[2]["id"] == "sub_new"
        stripe.retrieve_subscription.assert_not_awaited()
