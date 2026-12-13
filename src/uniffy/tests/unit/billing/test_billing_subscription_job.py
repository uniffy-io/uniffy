"""Owner changes reach Stripe once, charge increases now or wait for payment, credit decreases
later, and stay typed.
"""

from collections.abc import Iterator
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from uniffy.core.audit.actions import Action
from uniffy.core.models.billing import BillingAccount, BillingPlan, BillingStatus
from uniffy.core.types import generate_id
from uniffy.domains.billing.config import BillingConfig
from uniffy.domains.billing.errors import (
    BillingNoSubscriptionError,
    BillingPaymentFailedError,
    BillingProviderUnavailableError,
    BillingReason,
)
from uniffy.domains.billing.jobs import jobs, subscription
from uniffy.domains.billing.jobs.contracts import SubscriptionAction
from uniffy.domains.billing.stripe import StripeError
from uniffy.domains.billing.sync import SyncSource
from uniffy.tests.unit.billing.fakes import (
    BUSINESS_PRICE,
    PRICES,
    FakeStripe,
    billing_config,
    fake_session,
    session_opener,
)

_MODULE = "uniffy.domains.billing.jobs.subscription"
_PENDING = "uniffy.domains.billing.jobs.pending"
ORG_ID = generate_id()
ACTOR_ID = generate_id()
PERIOD_END = int((datetime.now(UTC) + timedelta(days=20)).timestamp())
CHARGE_NOW = {"proration_behavior": "always_invoice", "payment_behavior": "pending_if_incomplete"}
CREDIT_LATER = {"proration_behavior": "create_prorations"}


def _stripe_subscription(
    *,
    status: str = "active",
    lookup_key: str = "uniffy_team_monthly",
    seats: int = 5,
    unit_amount: int | None = 700,
    **fields: Any,
) -> dict[str, Any]:
    return {
        "id": "sub_1",
        "customer": "cus_1",
        "status": status,
        "cancel_at_period_end": False,
        "items": {
            "data": [
                {
                    "id": "si_1",
                    "quantity": seats,
                    "current_period_end": PERIOD_END,
                    "price": {
                        "id": "price_old",
                        "lookup_key": lookup_key,
                        "unit_amount": unit_amount,
                    },
                }
            ]
        },
        **fields,
    }


def _business(seats: int) -> dict[str, Any]:
    return _stripe_subscription(lookup_key="uniffy_business_monthly", seats=seats, unit_amount=1500)


def _account(**fields: Any) -> BillingAccount:
    values: dict[str, Any] = {
        "organization_id": ORG_ID,
        "stripe_customer_id": "cus_1",
        "stripe_subscription_id": "sub_1",
        "plan": BillingPlan.TEAM,
        "status": BillingStatus.ACTIVE,
        "seats": 5,
    }
    values.update(fields)
    return BillingAccount(**values)


@dataclass
class Harness:
    session: MagicMock
    stripe: FakeStripe
    apply: AsyncMock
    gone: AsyncMock
    lock: AsyncMock
    account_read: AsyncMock
    floor: AsyncMock
    prices: AsyncMock
    audit: AsyncMock

    async def update(
        self, action: SubscriptionAction, plan: str | None = None, seats: int | None = None
    ) -> dict[str, Any]:
        return await subscription.update_subscription(
            {"job_id": "job-1"}, billing_config(), ORG_ID, ACTOR_ID, action.value, plan, seats
        )

    def change_form(self) -> dict[str, Any]:
        return self.stripe.update_subscription.await_args.args[1]


@pytest.fixture
def harness() -> Iterator[Harness]:
    stripe = FakeStripe()
    session = fake_session()
    with (
        patch(f"{_MODULE}.open_session", session_opener(session)),
        patch(f"{_MODULE}.stripe_client", MagicMock(return_value=stripe)),
        patch(f"{_MODULE}.require_owner", AsyncMock()),
        patch(f"{_MODULE}.require_seats_cover_members", AsyncMock()) as floor,
        patch(f"{_MODULE}.load_organization_prices", AsyncMock(return_value=PRICES)) as prices,
        patch(f"{_MODULE}.lock_billing_account", AsyncMock(return_value=_account())) as lock,
        patch(f"{_MODULE}.get_billing_account", AsyncMock(return_value=_account())) as read,
        patch(f"{_MODULE}.stage_subscription", AsyncMock(return_value=True)) as apply,
        patch(f"{_PENDING}.stage_subscription", new=apply),
        patch(f"{_PENDING}.stage_billing_audit", AsyncMock()) as audit,
        patch(f"{_MODULE}.stage_subscription_gone", AsyncMock(return_value=True)) as gone,
    ):
        yield Harness(session, stripe, apply, gone, lock, read, floor, prices, audit)


class TestChange:
    async def test_more_seats_are_charged_now_and_apply_once_paid(self, harness: Harness) -> None:
        harness.stripe.retrieve_subscription.return_value = _stripe_subscription()
        updated = _stripe_subscription(seats=8)
        harness.stripe.update_subscription.return_value = updated

        assert await harness.update(SubscriptionAction.CHANGE, "TEAM", 8) == {"applied": True}

        subscription_id, form = harness.stripe.update_subscription.await_args.args
        assert subscription_id == "sub_1"
        # A seat change keeps the subscribed price, even one a newer price has replaced.
        assert form == {"items": [{"id": "si_1", "quantity": 8}], **CHARGE_NOW}
        assert harness.stripe.update_subscription.await_args.kwargs["idempotency_key"] == (
            "uniffy:subscription:sub_1:change:job-1"
        )
        args, kwargs = harness.apply.await_args
        assert args[2] is updated
        assert (kwargs["source"], kwargs["actor_user_id"]) == (SyncSource.OWNER, ACTOR_ID)
        harness.session.commit.assert_awaited_once()
        # Raising the cap never needs the organization row.
        harness.session.execute.assert_not_awaited()

    async def test_fewer_seats_hold_the_organization_before_counting_members(
        self, harness: Harness
    ) -> None:
        harness.stripe.retrieve_subscription.return_value = _stripe_subscription(seats=8)
        harness.stripe.update_subscription.return_value = _stripe_subscription(seats=6)
        order: list[str] = []
        harness.floor.side_effect = lambda *_args: order.append("count")

        with patch(
            f"{_MODULE}._hold_organization",
            AsyncMock(side_effect=lambda *_args: order.append("hold")),
        ) as hold:
            await harness.update(SubscriptionAction.CHANGE, "TEAM", 6)

        assert harness.change_form() == {"items": [{"id": "si_1", "quantity": 6}], **CREDIT_LATER}
        assert hold.await_args.args[1] == ORG_ID
        # The lock semantics themselves are proven against PostgreSQL in test_billing_caps.
        assert order == ["hold", "count"]

    async def test_more_seats_take_no_organization_hold(self, harness: Harness) -> None:
        harness.stripe.retrieve_subscription.return_value = _stripe_subscription(seats=6)
        harness.stripe.update_subscription.return_value = _stripe_subscription(seats=8)

        with patch(f"{_MODULE}._hold_organization", AsyncMock()) as hold:
            await harness.update(SubscriptionAction.CHANGE, "TEAM", 8)

        hold.assert_not_awaited()

    async def test_a_pricier_plan_is_charged_now(self, harness: Harness) -> None:
        harness.stripe.retrieve_subscription.return_value = _stripe_subscription()
        harness.stripe.update_subscription.return_value = _business(5)

        await harness.update(SubscriptionAction.CHANGE, "BUSINESS", 5)

        assert harness.change_form() == {
            "items": [{"id": "si_1", "quantity": 5, "price": "price_business"}],
            **CHARGE_NOW,
        }

    @pytest.mark.parametrize(
        ("seats", "settlement"),
        [(5, CREDIT_LATER), (11, CHARGE_NOW)],
        ids=["cheaper", "more_seats_outweigh_the_cheaper_price"],
    )
    async def test_a_cheaper_plan_settles_by_the_monthly_amount(
        self, harness: Harness, seats: int, settlement: dict[str, str]
    ) -> None:
        # Business 5 seats is 75.00 a month; Team 5 is 35.00 and Team 11 is 77.00.
        harness.stripe.retrieve_subscription.return_value = _business(5)
        harness.stripe.update_subscription.return_value = _stripe_subscription(seats=seats)

        await harness.update(SubscriptionAction.CHANGE, "TEAM", seats)

        assert harness.change_form() == {
            "items": [{"id": "si_1", "quantity": seats, "price": "price_team"}],
            **settlement,
        }

    async def test_a_plan_switch_sells_the_organization_s_own_price(self, harness: Harness) -> None:
        custom = replace(BUSINESS_PRICE, price_id="price_business_custom", custom=True)
        harness.prices.return_value = {**PRICES, BillingPlan.BUSINESS: custom}
        harness.stripe.retrieve_subscription.return_value = _stripe_subscription()
        harness.stripe.update_subscription.return_value = _business(5)

        await harness.update(SubscriptionAction.CHANGE, "BUSINESS", 5)

        assert harness.prices.await_args.args[1] == ORG_ID
        assert harness.change_form()["items"] == [
            {"id": "si_1", "quantity": 5, "price": "price_business_custom"}
        ]

    @pytest.mark.parametrize(
        ("unit_amount", "settlement"),
        [(2000, CREDIT_LATER), (1000, CHARGE_NOW), (None, CHARGE_NOW)],
        ids=["paying_more_than_business", "paying_less", "unknown_amount"],
    )
    async def test_the_direction_follows_what_the_subscription_really_pays(
        self, harness: Harness, unit_amount: int | None, settlement: dict[str, str]
    ) -> None:
        # Team's list price is 7.00, but this subscription pays its own; Business is 15.00.
        harness.stripe.retrieve_subscription.return_value = _stripe_subscription(
            unit_amount=unit_amount
        )
        harness.stripe.update_subscription.return_value = _business(5)

        await harness.update(SubscriptionAction.CHANGE, "BUSINESS", 5)

        assert harness.change_form() == {
            "items": [{"id": "si_1", "quantity": 5, "price": "price_business"}],
            **settlement,
        }

    async def test_a_seat_change_needs_no_price_for_the_plan(self, harness: Harness) -> None:
        harness.prices.return_value = {}
        harness.stripe.retrieve_subscription.return_value = _stripe_subscription()
        harness.stripe.update_subscription.return_value = _stripe_subscription(seats=6)

        await harness.update(SubscriptionAction.CHANGE, "TEAM", 6)

        harness.prices.assert_not_awaited()
        assert harness.change_form()["items"] == [{"id": "si_1", "quantity": 6}]

    async def test_a_refused_payment_changes_nothing(self, harness: Harness, enable_billing) -> None:
        enable_billing()
        harness.stripe.retrieve_subscription.return_value = _stripe_subscription()
        harness.stripe.update_subscription.side_effect = StripeError(
            402, "card_error", "card_declined"
        )

        with pytest.raises(BillingPaymentFailedError):
            await harness.update(SubscriptionAction.CHANGE, "TEAM", 8)
        answer = await jobs.update_subscription(
            {}, str(ORG_ID), str(ACTOR_ID), SubscriptionAction.CHANGE.value, "TEAM", 8
        )

        assert answer == {"error": BillingReason.PAYMENT_FAILED.value}
        harness.apply.assert_not_awaited()
        harness.session.commit.assert_not_awaited()

    async def test_an_unchanged_order_skips_the_write(self, harness: Harness) -> None:
        current = _stripe_subscription()
        harness.stripe.retrieve_subscription.return_value = current

        assert await harness.update(SubscriptionAction.CHANGE, "TEAM", 5) == {"applied": True}

        harness.stripe.update_subscription.assert_not_awaited()
        assert harness.apply.await_args.args[2] is current

    async def test_a_subscription_stripe_ended_is_recorded_and_refused(
        self, harness: Harness
    ) -> None:
        harness.stripe.retrieve_subscription.return_value = _stripe_subscription(status="canceled")

        with pytest.raises(BillingNoSubscriptionError):
            await harness.update(SubscriptionAction.CHANGE, "TEAM", 8)

        harness.apply.assert_awaited_once()
        harness.session.commit.assert_awaited_once()
        harness.stripe.update_subscription.assert_not_awaited()

    async def test_a_subscription_stripe_forgot_is_marked_gone(self, harness: Harness) -> None:
        harness.stripe.retrieve_subscription.side_effect = StripeError(404, None, "resource_missing")

        with pytest.raises(BillingNoSubscriptionError):
            await harness.update(SubscriptionAction.CANCEL)

        harness.gone.assert_awaited_once()
        harness.session.commit.assert_awaited_once()

    async def test_no_plan_holding_subscription_is_refused_before_stripe(
        self, harness: Harness
    ) -> None:
        harness.lock.return_value = _account(status=BillingStatus.UNPAID)

        with pytest.raises(BillingNoSubscriptionError):
            await harness.update(SubscriptionAction.CANCEL)

        harness.stripe.retrieve_subscription.assert_not_awaited()


HOSTED = "https://invoice.stripe.com/i/acct_1/test_1"
EXPIRES_AT = int((datetime.now(UTC) + timedelta(hours=23)).timestamp())


def _waiting(seats: int, *, invoice: str = "in_wait") -> dict[str, Any]:
    """What Stripe answers when the charge for `seats` did not go through: items unchanged."""
    current = _stripe_subscription()
    item = current["items"]["data"][0]
    return {
        **current,
        "latest_invoice": invoice,
        "pending_update": {
            "expires_at": EXPIRES_AT,
            "subscription_items": [{"id": item["id"], "quantity": seats, "price": item["price"]}],
        },
    }


def _open_invoice(intent_status: str, url: str = HOSTED) -> dict[str, Any]:
    intent = {"id": "pi_1", "status": intent_status}
    return {
        "id": "in_wait",
        "status": "open",
        "hosted_invoice_url": url,
        "payments": {"data": [{"payment": {"type": "payment_intent", "payment_intent": intent}}]},
    }


class TestWaitingChange:
    async def test_a_charge_paid_at_once_applies_without_an_invoice_read(
        self, harness: Harness
    ) -> None:
        harness.stripe.retrieve_subscription.return_value = _stripe_subscription()
        harness.stripe.update_subscription.return_value = _stripe_subscription(seats=6)

        assert await harness.update(SubscriptionAction.CHANGE, "TEAM", 6) == {"applied": True}

        harness.stripe.retrieve_invoice.assert_not_awaited()

    @pytest.mark.parametrize(
        ("intent_status", "issue"),
        [
            ("requires_action", "authentication_required"),
            ("requires_payment_method", "declined"),
        ],
        ids=["needs_authentication", "declined"],
    )
    async def test_an_unpaid_charge_waits_on_the_hosted_invoice(
        self, harness: Harness, intent_status: str, issue: str
    ) -> None:
        harness.stripe.retrieve_subscription.return_value = _stripe_subscription()
        waiting = _waiting(6)
        harness.stripe.update_subscription.return_value = waiting
        order: list[str] = []
        harness.session.commit.side_effect = lambda: order.append("commit")

        def read_invoice(*_args: Any, **_kwargs: Any) -> dict[str, Any]:
            order.append("invoice")
            return _open_invoice(intent_status)

        harness.stripe.retrieve_invoice.side_effect = read_invoice

        answer = await harness.update(SubscriptionAction.CHANGE, "TEAM", 6)

        assert answer == {
            "applied": False,
            "payment_pending": True,
            "payment_url": HOSTED,
            "payment_issue": issue,
        }
        args, kwargs = harness.stripe.retrieve_invoice.await_args
        assert (args, kwargs) == (("in_wait",), {"expand": ["payments.data.payment.payment_intent"]})
        # The account records the waiting change before Stripe is asked anything more.
        assert harness.apply.await_args.args[2] is waiting
        assert order == ["commit", "invoice"]

    async def test_an_unreadable_invoice_still_reports_the_wait(self, harness: Harness) -> None:
        harness.stripe.retrieve_subscription.return_value = _stripe_subscription()
        harness.stripe.update_subscription.return_value = _waiting(6)
        harness.stripe.retrieve_invoice.side_effect = StripeError(500, "api_error", None)

        answer = await harness.update(SubscriptionAction.CHANGE, "TEAM", 6)

        assert answer == {
            "applied": False,
            "payment_pending": True,
            "payment_url": None,
            "payment_issue": None,
        }
        harness.session.commit.assert_awaited_once()

    async def test_a_non_https_hosted_link_is_not_handed_out(self, harness: Harness) -> None:
        harness.stripe.retrieve_subscription.return_value = _stripe_subscription()
        harness.stripe.update_subscription.return_value = _waiting(6)
        harness.stripe.retrieve_invoice.return_value = _open_invoice(
            "requires_action", url="javascript:alert(1)"
        )

        answer = await harness.update(SubscriptionAction.CHANGE, "TEAM", 6)

        assert (answer["payment_url"], answer["payment_issue"]) == (None, "authentication_required")

    async def test_a_change_while_one_waits_replaces_it(self, harness: Harness) -> None:
        # Stripe voids the earlier invoice and cuts one for the new order.
        harness.stripe.retrieve_subscription.return_value = _waiting(6)
        harness.stripe.update_subscription.return_value = _waiting(7, invoice="in_next")
        harness.stripe.retrieve_invoice.return_value = _open_invoice("requires_action")

        answer = await harness.update(SubscriptionAction.CHANGE, "TEAM", 7)

        assert answer["payment_pending"] is True
        assert harness.change_form() == {"items": [{"id": "si_1", "quantity": 7}], **CHARGE_NOW}
        assert harness.stripe.retrieve_invoice.await_args.args == ("in_next",)

    async def test_asking_for_the_current_order_leaves_a_waiting_change_alone(
        self, harness: Harness
    ) -> None:
        harness.stripe.retrieve_subscription.return_value = _waiting(6)

        assert await harness.update(SubscriptionAction.CHANGE, "TEAM", 5) == {"applied": True}

        harness.stripe.update_subscription.assert_not_awaited()
        harness.stripe.void_invoice.assert_not_awaited()
        harness.stripe.retrieve_invoice.assert_not_awaited()


class TestDiscardPending:
    async def test_keeping_the_plan_voids_the_invoice_and_audits(self, harness: Harness) -> None:
        settled = _stripe_subscription()
        harness.stripe.retrieve_subscription.side_effect = [_waiting(6), settled]

        assert await harness.update(SubscriptionAction.DISCARD_PENDING) == {"applied": True}

        args, kwargs = harness.stripe.void_invoice.await_args
        assert args == ("in_wait",)
        assert kwargs["idempotency_key"] == "uniffy:invoice-void:in_wait"
        harness.stripe.update_subscription.assert_not_awaited()
        args, kwargs = harness.apply.await_args
        assert args[2] is settled
        assert (kwargs["source"], kwargs["actor_user_id"]) == (SyncSource.OWNER, ACTOR_ID)
        audit = harness.audit.await_args
        assert audit.args[1:] == (ORG_ID, ACTOR_ID)
        assert (audit.kwargs["tenant_action"], audit.kwargs["platform_action"]) == (
            Action.BILLING_PENDING_CHANGE_DISCARDED,
            Action.SYSTEM_BILLING_PENDING_CHANGE_DISCARDED,
        )
        assert audit.kwargs["details"] == {
            "source": "owner",
            "pending_plan": "team",
            "pending_seats": 6,
            "plan": "team",
            "seats": 5,
        }
        harness.session.commit.assert_awaited_once()

    async def test_nothing_waiting_voids_nothing(self, harness: Harness) -> None:
        current = _stripe_subscription()
        harness.stripe.retrieve_subscription.return_value = current

        assert await harness.update(SubscriptionAction.DISCARD_PENDING) == {"applied": False}

        harness.stripe.void_invoice.assert_not_awaited()
        harness.audit.assert_not_awaited()
        assert harness.apply.await_args.args[2] is current

    async def test_a_change_paid_meanwhile_is_applied_not_discarded(self, harness: Harness) -> None:
        paid = _stripe_subscription(seats=6)
        harness.stripe.retrieve_subscription.side_effect = [_waiting(6), paid]
        harness.stripe.void_invoice.side_effect = StripeError(400, "invalid_request_error", None)

        assert await harness.update(SubscriptionAction.DISCARD_PENDING) == {"applied": False}

        assert harness.apply.await_args.args[2] is paid
        harness.audit.assert_not_awaited()

    async def test_a_stripe_outage_leaves_the_change_waiting(self, harness: Harness) -> None:
        harness.stripe.retrieve_subscription.return_value = _waiting(6)
        harness.stripe.void_invoice.side_effect = StripeError(503, "api_error", None)

        with pytest.raises(StripeError):
            await harness.update(SubscriptionAction.DISCARD_PENDING)

        harness.apply.assert_not_awaited()
        harness.session.commit.assert_not_awaited()


class TestCancelAndResume:
    async def test_cancel_asks_for_period_end(self, harness: Harness) -> None:
        harness.stripe.retrieve_subscription.return_value = _stripe_subscription()
        harness.stripe.update_subscription.return_value = _stripe_subscription(
            cancel_at_period_end=True
        )

        await harness.update(SubscriptionAction.CANCEL)

        assert harness.stripe.update_subscription.await_args.args[1] == {
            "cancel_at_period_end": True
        }

    async def test_cancel_twice_writes_once(self, harness: Harness) -> None:
        harness.stripe.retrieve_subscription.return_value = _stripe_subscription(
            cancel_at_period_end=True
        )

        assert await harness.update(SubscriptionAction.CANCEL) == {"applied": True}

        harness.stripe.update_subscription.assert_not_awaited()

    @pytest.mark.parametrize(
        ("fields", "form"),
        [
            ({"cancel_at_period_end": True}, {"cancel_at_period_end": False}),
            ({"cancel_at": PERIOD_END}, {"cancel_at": ""}),
        ],
    )
    async def test_resume_clears_whichever_cancellation_is_set(
        self, harness: Harness, fields: dict[str, Any], form: dict[str, Any]
    ) -> None:
        harness.stripe.retrieve_subscription.return_value = _stripe_subscription(**fields)
        harness.stripe.update_subscription.return_value = _stripe_subscription()

        await harness.update(SubscriptionAction.RESUME)

        assert harness.stripe.update_subscription.await_args.args[1] == form


def _line(
    amount: int,
    start: int,
    *,
    proration: bool = True,
    tax: int = 0,
    tax_behavior: str = "exclusive",
) -> dict[str, Any]:
    return {
        "amount": amount,
        "period": {"start": start, "end": PERIOD_END},
        "taxes": [{"amount": tax, "tax_behavior": tax_behavior}],
        "parent": {
            "type": "subscription_item_details",
            "subscription_item_details": {"proration": proration},
        },
    }


class TestPreview:
    async def test_a_decrease_is_this_change_s_credit_with_its_tax(self, harness: Harness) -> None:
        harness.stripe.retrieve_subscription.return_value = _stripe_subscription(seats=8)

        def priced(form: dict[str, Any], **_: Any) -> dict[str, Any]:
            now = form["subscription_details"]["proration_date"]
            return {
                "currency": "eur",
                "amount_due": 3000,
                "lines": {
                    "data": [
                        _line(-3500, now, tax=-700),
                        _line(2100, now, tax=420),
                        # Inclusive tax already sits inside the amount.
                        {**_line(-700, now, tax=-117, tax_behavior="inclusive"), "proration": True},
                        # An earlier change this period, already waiting on the next invoice.
                        _line(2100, now - 3600, tax=420),
                        _line(2100, PERIOD_END, proration=False, tax=420),
                    ]
                },
            }

        harness.stripe.create_invoice_preview.side_effect = priced

        preview = await subscription.preview_change(
            {"job_id": "job-1"}, billing_config(), ORG_ID, "TEAM", 6
        )

        assert preview == {
            "increase": False,
            "charged_now": 0,
            "next_invoice_credit": 2380,
            "next_amount": 3000,
            "currency": "eur",
            "next_at": PERIOD_END,
        }
        harness.stripe.create_invoice_preview.assert_awaited_once()
        details = harness.stripe.create_invoice_preview.await_args.args[0]["subscription_details"]
        assert details["items"] == [{"id": "si_1", "quantity": 6}]
        assert details["proration_behavior"] == "create_prorations"

    async def test_an_increase_is_the_charge_now_and_the_renewal_alone(
        self, harness: Harness
    ) -> None:
        harness.stripe.retrieve_subscription.return_value = _stripe_subscription()
        charge = {"currency": "eur", "amount_due": 9800, "total": 9800, "starting_balance": 0}
        renewal = {
            "currency": "eur",
            "amount_due": 9800,
            "lines": {
                "data": [
                    # Swept into the charge above, so it is not billed again.
                    _line(-700, PERIOD_END - 86400),
                    _line(10500, PERIOD_END, proration=False, tax=2100),
                ]
            },
        }
        harness.stripe.create_invoice_preview.side_effect = [charge, renewal]

        preview = await subscription.preview_change(
            {"job_id": "job-1"}, billing_config(), ORG_ID, "BUSINESS", 7
        )

        assert preview == {
            "increase": True,
            "charged_now": 9800,
            "next_invoice_credit": 0,
            "next_amount": 12600,
            "currency": "eur",
            "next_at": PERIOD_END,
        }
        now_call, renewal_call = harness.stripe.create_invoice_preview.await_args_list
        item = {"id": "si_1", "quantity": 7, "price": "price_business"}
        now_details = now_call.args[0]["subscription_details"]
        assert (now_details["items"], now_details["proration_behavior"]) == (
            [item],
            "always_invoice",
        )
        assert renewal_call.args[0]["subscription_details"] == {
            "items": [item],
            "proration_behavior": "none",
        }

    async def test_a_charge_below_zero_leaves_credit_for_the_renewal(self, harness: Harness) -> None:
        harness.stripe.retrieve_subscription.return_value = _stripe_subscription(seats=5)
        # Credit from an earlier decrease outweighs this increase.
        charge = {"currency": "eur", "amount_due": 0, "total": -100, "starting_balance": -50}
        renewal = {"lines": {"data": [_line(2100, PERIOD_END, proration=False)]}}
        harness.stripe.create_invoice_preview.side_effect = [charge, renewal]

        preview = await subscription.preview_change({}, billing_config(), ORG_ID, "TEAM", 6)

        assert (preview["increase"], preview["charged_now"], preview["next_amount"]) == (
            True,
            0,
            1950,
        )

    async def test_preview_needs_a_plan_holding_subscription(self, harness: Harness) -> None:
        harness.account_read.return_value = _account(status=BillingStatus.CANCELED)

        with pytest.raises(BillingNoSubscriptionError):
            await subscription.preview_change({}, billing_config(), ORG_ID, "TEAM", 7)

        harness.stripe.retrieve_subscription.assert_not_awaited()


class TestPortal:
    async def test_the_portal_uses_the_configured_layout(self, harness: Harness) -> None:
        harness.stripe.create_portal_session.return_value = {"url": "https://billing.stripe.com/p/1"}
        config = BillingConfig(
            api_key="sk_test_x",
            webhook_secret="whsec_x",
            tax_mode=billing_config().tax_mode,
            portal_configuration_id="bpc_1",
            free_orgs_per_user=billing_config().free_orgs_per_user,
        )

        answer = await subscription.open_portal({"job_id": "j"}, config, ORG_ID, ACTOR_ID)

        assert answer == {"url": "https://billing.stripe.com/p/1"}
        form = harness.stripe.create_portal_session.await_args.args[0]
        assert form["customer"] == "cus_1"
        assert form["configuration"] == "bpc_1"
        harness.stripe.list_portal_configurations.assert_not_awaited()

    async def test_without_one_configured_the_marked_layout_is_used(self, harness: Harness) -> None:
        harness.stripe.create_portal_session.return_value = {"url": "https://billing.stripe.com/p/1"}

        await subscription.open_portal({}, billing_config(), ORG_ID, ACTOR_ID)

        # Never the account default, which may allow seat and plan changes.
        form = harness.stripe.create_portal_session.await_args.args[0]
        assert form["configuration"] == "bpc_marked"

    async def test_no_marked_layout_refuses_the_portal(self, harness: Harness) -> None:
        harness.stripe.list_portal_configurations.return_value = [
            {"id": "bpc_default", "metadata": {}}
        ]

        with pytest.raises(BillingProviderUnavailableError):
            await subscription.open_portal({}, billing_config(), ORG_ID, ACTOR_ID)

        harness.stripe.create_portal_session.assert_not_awaited()

    async def test_a_non_https_portal_link_is_not_handed_out(self, harness: Harness) -> None:
        harness.stripe.create_portal_session.return_value = {"url": "javascript:alert(1)"}

        with pytest.raises(BillingProviderUnavailableError):
            await subscription.open_portal({}, billing_config(), ORG_ID, ACTOR_ID)


async def test_the_job_answers_a_refusal_as_its_reason(harness: Harness, enable_billing) -> None:
    enable_billing()
    harness.lock.return_value = None

    answer = await jobs.update_subscription(
        {}, str(ORG_ID), str(ACTOR_ID), SubscriptionAction.RESUME.value, None, None
    )

    assert answer == {"error": BillingReason.NO_SUBSCRIPTION.value}
