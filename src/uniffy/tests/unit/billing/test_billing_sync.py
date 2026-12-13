"""Stripe subscription state maps onto the billing row, its pin, caps and a paired audit trail."""

from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from uniffy.core.audit.actions import Action
from uniffy.core.models.billing import BillingAccount, BillingPlan, BillingStatus
from uniffy.core.types import generate_id
from uniffy.domains.billing.catalog import GIB
from uniffy.domains.billing.entitlements import EntitlementSource
from uniffy.domains.billing.expiry import stage_comp_expiry, stage_special_terms_expiry
from uniffy.domains.billing.pending import PendingChange, stored_pending_change
from uniffy.domains.billing.sync import (
    OperatorChange,
    SubscriptionRefused,
    SyncSource,
    parse_subscription,
    stage_subscription,
    stage_subscription_gone,
)
from uniffy.domains.billing.terms import TermsVersion, build_terms_book
from uniffy.tests.unit.billing.fakes import terms_version

_MODULE = "uniffy.domains.billing.sync"
_EXPIRY = "uniffy.domains.billing.expiry"
_AUDIT_WRITER = "uniffy.domains.billing.audit.write_audit_event"
NOW = datetime(2026, 12, 11, 12, 0, tzinfo=UTC)
ITEM_PERIOD_END = int((NOW + timedelta(days=30)).timestamp())
SUBSCRIPTION_PERIOD_END = int((NOW + timedelta(days=3)).timestamp())


def _subscription(
    *,
    status: str = "active",
    quantity: int = 7,
    price: dict[str, Any] | None = None,
    item_period_end: int | None = ITEM_PERIOD_END,
    **fields: Any,
) -> dict[str, Any]:
    item: dict[str, Any] = {
        "id": "si_1",
        "quantity": quantity,
        "price": price or {"id": "price_team", "lookup_key": "uniffy_team_monthly"},
    }
    if item_period_end is not None:
        item["current_period_end"] = item_period_end
    return {
        "id": "sub_1",
        "customer": "cus_1",
        "status": status,
        "cancel_at_period_end": False,
        "cancel_at": None,
        "current_period_end": SUBSCRIPTION_PERIOD_END,
        "items": {"data": [item]},
        **fields,
    }


def _account(**fields: Any) -> BillingAccount:
    values: dict[str, Any] = {"organization_id": generate_id(), "stripe_customer_id": "cus_1"}
    values.update(fields)
    return BillingAccount(**values)


@dataclass
class Effects:
    caps: AsyncMock
    audit: AsyncMock
    # Whether the organization already carries the caps of the entitlement being applied.
    caps_in_line: AsyncMock
    pin: MagicMock

    def audit_actions(self) -> list[str]:
        return [call.kwargs["action"] for call in self.audit.await_args_list]


@pytest.fixture
def effects() -> Iterator[Effects]:
    caps = AsyncMock()
    with (
        patch(f"{_MODULE}.stage_billing_caps", new=caps),
        patch(f"{_EXPIRY}.stage_billing_caps", new=caps),
        patch(_AUDIT_WRITER, new=AsyncMock()) as audit,
        patch(f"{_MODULE}.caps_in_line", new=AsyncMock(return_value=True)) as in_line,
        patch(f"{_MODULE}.pin_subscription_terms", new=MagicMock()) as pin,
    ):
        yield Effects(caps=caps, audit=audit, caps_in_line=in_line, pin=pin)


class TestParseSubscription:
    def test_the_item_period_end_wins_over_the_subscription_field(self) -> None:
        state = parse_subscription(_subscription())

        assert state.current_period_end == datetime.fromtimestamp(ITEM_PERIOD_END, UTC)
        assert (state.plan, state.seats, state.status) == (
            BillingPlan.TEAM,
            7,
            BillingStatus.ACTIVE,
        )
        assert state.item_id == "si_1"

    def test_the_subscription_period_end_is_the_fallback(self) -> None:
        state = parse_subscription(_subscription(item_period_end=None))

        assert state.current_period_end == datetime.fromtimestamp(SUBSCRIPTION_PERIOD_END, UTC)

    def test_a_price_whose_lookup_key_moved_maps_through_its_metadata(self) -> None:
        price = {"id": "price_old", "lookup_key": None, "metadata": {"uniffy_plan": "BUSINESS"}}

        assert parse_subscription(_subscription(price=price)).plan is BillingPlan.BUSINESS

    @pytest.mark.parametrize(
        "price",
        [
            {"id": "price_other", "lookup_key": "someone_elses_price"},
            {"id": "price_free", "metadata": {"uniffy_plan": "FREE"}},
        ],
    )
    def test_a_price_outside_the_catalog_is_refused(self, price: dict[str, Any]) -> None:
        with pytest.raises(SubscriptionRefused) as refused:
            parse_subscription(_subscription(price=price))

        assert refused.value.code == "unknown_price"

    def test_a_status_stripe_added_later_is_refused(self) -> None:
        with pytest.raises(SubscriptionRefused) as refused:
            parse_subscription(_subscription(status="hibernating"))

        assert refused.value.code == "unknown_status"

    def test_a_dated_cancellation_counts_as_ending_at_period_end(self) -> None:
        state = parse_subscription(_subscription(cancel_at=ITEM_PERIOD_END))

        assert state.cancel_at_period_end is True

    def test_an_expanded_customer_reads_as_its_id(self) -> None:
        state = parse_subscription(_subscription(customer={"id": "cus_1", "email": "a@b.c"}))

        assert state.customer_id == "cus_1"


class TestApplySubscription:
    async def test_a_new_subscription_sets_plan_caps_and_one_audit_pair(
        self, effects: Effects
    ) -> None:
        account = _account(
            pending_checkout_session_id="cs_open",
            pending_checkout_expires_at=NOW + timedelta(minutes=30),
        )
        actor = generate_id()

        changed = await stage_subscription(
            MagicMock(),
            account,
            _subscription(),
            NOW,
            source=SyncSource.CHECKOUT,
            actor_user_id=actor,
        )

        assert changed is True
        assert account.stripe_subscription_id == "sub_1"
        assert (account.plan, account.seats, account.status) == (
            BillingPlan.TEAM,
            7,
            BillingStatus.ACTIVE,
        )
        assert account.current_period_end == datetime.fromtimestamp(ITEM_PERIOD_END, UTC)
        assert account.pending_checkout_session_id is None
        assert account.last_synced_at == NOW
        entitlement = effects.caps.await_args.args[2]
        assert (entitlement.plan, entitlement.seats, entitlement.source) == (
            BillingPlan.TEAM,
            7,
            EntitlementSource.SUBSCRIPTION,
        )
        assert effects.audit_actions() == [
            Action.BILLING_SUBSCRIPTION_CHANGED,
            Action.SYSTEM_BILLING_SUBSCRIPTION_CHANGED,
        ]
        tenant, platform = (call.kwargs for call in effects.audit.await_args_list)
        assert tenant["organization_id"] == account.organization_id
        assert platform["organization_id"] is None
        assert platform["resource_id"] == account.organization_id
        assert tenant["actor_user_id"] == actor
        assert tenant["details"]["source"] == "checkout"
        # Stripe ids and customer details stay out of the audit trail.
        assert "cus_1" not in repr(tenant["details"])
        assert "sub_1" not in repr(tenant["details"])

    async def test_replaying_the_same_state_writes_nothing(self, effects: Effects) -> None:
        account = _account()
        await stage_subscription(
            MagicMock(), account, _subscription(), NOW, source=SyncSource.WEBHOOK
        )
        effects.caps.reset_mock()
        effects.audit.reset_mock()

        changed = await stage_subscription(
            MagicMock(), account, _subscription(), NOW, source=SyncSource.WEBHOOK
        )

        assert changed is False
        effects.caps.assert_not_awaited()
        effects.audit.assert_not_awaited()

    async def test_a_renewal_moves_the_period_without_caps_or_audit(self, effects: Effects) -> None:
        account = _account()
        await stage_subscription(
            MagicMock(), account, _subscription(), NOW, source=SyncSource.WEBHOOK
        )
        effects.caps.reset_mock()
        effects.audit.reset_mock()
        renewed_end = ITEM_PERIOD_END + 30 * 86400

        changed = await stage_subscription(
            MagicMock(),
            account,
            _subscription(item_period_end=renewed_end),
            NOW,
            source=SyncSource.WEBHOOK,
        )

        assert changed is True
        assert account.current_period_end == datetime.fromtimestamp(renewed_end, UTC)
        effects.caps.assert_not_awaited()
        effects.audit.assert_not_awaited()

    async def test_past_due_keeps_the_caps_and_records_the_status(self, effects: Effects) -> None:
        account = _account()
        await stage_subscription(
            MagicMock(), account, _subscription(), NOW, source=SyncSource.WEBHOOK
        )
        effects.caps.reset_mock()
        effects.audit.reset_mock()

        await stage_subscription(
            MagicMock(), account, _subscription(status="past_due"), NOW, source=SyncSource.WEBHOOK
        )

        assert account.status is BillingStatus.PAST_DUE
        effects.caps.assert_not_awaited()
        assert effects.audit_actions()[0] == Action.BILLING_SUBSCRIPTION_CHANGED

    @pytest.mark.parametrize("status", ["canceled", "unpaid"])
    async def test_a_lapsed_subscription_falls_back_to_free_caps(
        self, effects: Effects, status: str
    ) -> None:
        account = _account()
        await stage_subscription(
            MagicMock(), account, _subscription(), NOW, source=SyncSource.WEBHOOK
        )
        effects.caps.reset_mock()

        await stage_subscription(
            MagicMock(), account, _subscription(status=status), NOW, source=SyncSource.WEBHOOK
        )

        entitlement = effects.caps.await_args.args[2]
        assert entitlement.plan is BillingPlan.FREE
        assert entitlement.max_members == 5

    async def test_an_active_comp_keeps_its_caps_through_a_subscription(
        self, effects: Effects
    ) -> None:
        account = _account(comp_plan=BillingPlan.BUSINESS, comp_seats=50)

        await stage_subscription(
            MagicMock(), account, _subscription(), NOW, source=SyncSource.WEBHOOK
        )

        assert account.plan is BillingPlan.TEAM
        effects.caps.assert_not_awaited()

    async def test_seats_bought_beyond_a_comp_raise_the_caps(self, effects: Effects) -> None:
        account = _account(comp_plan=BillingPlan.TEAM, comp_seats=10)

        await stage_subscription(
            MagicMock(), account, _subscription(quantity=25), NOW, source=SyncSource.CHECKOUT
        )

        entitlement = effects.caps.await_args.args[2]
        assert (entitlement.plan, entitlement.max_members) == (BillingPlan.TEAM, 25)
        assert entitlement.source is EntitlementSource.COMP_AND_SUBSCRIPTION
        assert effects.caps.await_args.args[1] is account

    async def test_a_seat_change_writes_the_caps_of_the_new_seats(self, effects: Effects) -> None:
        account = _account()
        await stage_subscription(
            MagicMock(), account, _subscription(quantity=10), NOW, source=SyncSource.WEBHOOK
        )
        effects.caps.reset_mock()

        await stage_subscription(
            MagicMock(), account, _subscription(quantity=11), NOW, source=SyncSource.WEBHOOK
        )

        assert effects.caps.await_args.args[1] is account
        assert effects.caps.await_args.args[2].seats == 11

    async def test_caps_older_terms_wrote_are_replaced_with_no_entitlement_change(
        self, effects: Effects
    ) -> None:
        # Two seats bill as the five seat floor, so going to five leaves the entitlement as is.
        account = _account(
            stripe_subscription_id="sub_1",
            plan=BillingPlan.TEAM,
            seats=2,
            status=BillingStatus.ACTIVE,
        )
        effects.caps_in_line.return_value = False

        await stage_subscription(
            MagicMock(), account, _subscription(quantity=5), NOW, source=SyncSource.OWNER
        )

        entitlement = effects.caps.await_args.args[2]
        assert (entitlement.plan, entitlement.max_members) == (BillingPlan.TEAM, 5)
        assert effects.caps_in_line.await_args.args[1:] == (account, entitlement)

    async def test_another_customers_subscription_is_refused_untouched(
        self, effects: Effects
    ) -> None:
        account = _account(stripe_customer_id="cus_other")

        with pytest.raises(SubscriptionRefused) as refused:
            await stage_subscription(
                MagicMock(), account, _subscription(), NOW, source=SyncSource.WEBHOOK
            )

        assert refused.value.code == "customer_mismatch"
        assert account.stripe_subscription_id is None
        assert account.status is BillingStatus.NONE
        effects.caps.assert_not_awaited()
        effects.audit.assert_not_awaited()


PENDING_EXPIRES_AT = int((NOW + timedelta(hours=23)).timestamp())
BUSINESS_PRICE = {"id": "price_business", "lookup_key": "uniffy_business_monthly"}


def _waiting(*, quantity: int = 8, price: dict[str, Any] | None = None) -> dict[str, Any]:
    """Seven seats on Team, with an increase waiting on invoice in_wait."""
    current = _subscription()
    item = current["items"]["data"][0]
    return {
        **current,
        "latest_invoice": "in_wait",
        "pending_update": {
            "expires_at": PENDING_EXPIRES_AT,
            "subscription_items": [
                {"id": item["id"], "quantity": quantity, "price": price or item["price"]}
            ],
        },
    }


class TestPendingChange:
    def test_a_waiting_increase_is_read_beside_the_items_stripe_kept(self) -> None:
        state = parse_subscription(_waiting())

        assert (state.plan, state.seats) == (BillingPlan.TEAM, 7)
        assert state.pending == PendingChange(
            plan=BillingPlan.TEAM,
            seats=8,
            expires_at=datetime.fromtimestamp(PENDING_EXPIRES_AT, UTC),
            invoice_id="in_wait",
        )

    def test_a_waiting_plan_switch_reads_the_new_price_s_plan(self) -> None:
        pending = parse_subscription(_waiting(quantity=7, price=BUSINESS_PRICE)).pending

        assert pending is not None
        assert (pending.plan, pending.seats) == (BillingPlan.BUSINESS, 7)

    def test_no_pending_update_reads_as_none(self) -> None:
        assert parse_subscription(_subscription(pending_update=None)).pending is None

    async def test_the_waiting_change_is_stored_and_the_caps_stay(self, effects: Effects) -> None:
        account = _account()
        await stage_subscription(
            MagicMock(), account, _subscription(), NOW, source=SyncSource.WEBHOOK
        )
        effects.caps.reset_mock()
        effects.audit.reset_mock()

        await stage_subscription(MagicMock(), account, _waiting(), NOW, source=SyncSource.OWNER)

        assert (account.plan, account.seats) == (BillingPlan.TEAM, 7)
        assert (
            account.pending_change_plan,
            account.pending_change_seats,
            account.pending_change_expires_at,
            account.pending_change_invoice_id,
        ) == (
            BillingPlan.TEAM,
            8,
            datetime.fromtimestamp(PENDING_EXPIRES_AT, UTC),
            "in_wait",
        )
        effects.caps.assert_not_awaited()
        effects.audit.assert_not_awaited()

    async def test_paid_the_change_applies_and_the_waiting_fields_clear(
        self, effects: Effects
    ) -> None:
        account = _account()
        await stage_subscription(MagicMock(), account, _waiting(), NOW, source=SyncSource.OWNER)
        effects.caps.reset_mock()
        effects.audit.reset_mock()

        await stage_subscription(
            MagicMock(), account, _subscription(quantity=8), NOW, source=SyncSource.WEBHOOK
        )

        assert account.seats == 8
        assert stored_pending_change(account, NOW) is None
        assert account.pending_change_invoice_id is None
        assert effects.caps.await_args.args[2].seats == 8
        assert effects.audit_actions() == [
            Action.BILLING_SUBSCRIPTION_CHANGED,
            Action.SYSTEM_BILLING_SUBSCRIPTION_CHANGED,
        ]

    async def test_dropped_by_stripe_the_waiting_fields_clear_and_nothing_else_moves(
        self, effects: Effects
    ) -> None:
        account = _account()
        await stage_subscription(MagicMock(), account, _waiting(), NOW, source=SyncSource.OWNER)
        effects.caps.reset_mock()
        effects.audit.reset_mock()

        await stage_subscription(
            MagicMock(), account, _subscription(), NOW, source=SyncSource.WEBHOOK
        )

        assert account.seats == 7
        assert account.pending_change_plan is None
        assert account.pending_change_expires_at is None
        effects.caps.assert_not_awaited()
        effects.audit.assert_not_awaited()

    async def test_a_subscription_stripe_forgot_waits_for_nothing(self, effects: Effects) -> None:
        account = _account()
        await stage_subscription(MagicMock(), account, _waiting(), NOW, source=SyncSource.OWNER)

        await stage_subscription_gone(MagicMock(), account, NOW, source=SyncSource.WEBHOOK)

        assert account.pending_change_seats is None
        assert account.pending_change_invoice_id is None

    def test_past_its_expiry_a_stored_change_reads_as_none(self) -> None:
        expires_at = NOW + timedelta(hours=1)
        account = _account(
            pending_change_plan=BillingPlan.TEAM,
            pending_change_seats=8,
            pending_change_expires_at=expires_at,
            pending_change_invoice_id="in_wait",
        )

        assert stored_pending_change(account, NOW) is not None
        assert stored_pending_change(account, expires_at) is None
        assert stored_pending_change(account, expires_at + timedelta(seconds=1)) is None


class TestGoneAndComps:
    async def test_a_subscription_stripe_forgot_reads_as_canceled(self, effects: Effects) -> None:
        account = _account(
            stripe_subscription_id="sub_1",
            plan=BillingPlan.TEAM,
            status=BillingStatus.ACTIVE,
            seats=4,
            cancel_at_period_end=True,
        )

        assert await stage_subscription_gone(MagicMock(), account, NOW, source=SyncSource.OWNER)

        assert account.status is BillingStatus.CANCELED
        assert account.cancel_at_period_end is False
        assert effects.caps.await_args.args[2].plan is BillingPlan.FREE

    async def test_a_lapsed_comp_ends_and_caps_return_to_the_subscription(
        self, effects: Effects
    ) -> None:
        account = _account(
            stripe_subscription_id="sub_1",
            plan=BillingPlan.TEAM,
            status=BillingStatus.ACTIVE,
            seats=6,
            comp_plan=BillingPlan.BUSINESS,
            comp_seats=40,
            comp_until=NOW - timedelta(minutes=1),
            comp_reason="design partner",
            comp_set_by_user_id=generate_id(),
        )

        assert await stage_comp_expiry(MagicMock(), account, NOW) is True

        assert account.comp_plan is None
        assert account.comp_reason is None
        assert account.comp_set_by_user_id is None
        entitlement = effects.caps.await_args.args[2]
        assert (entitlement.plan, entitlement.seats) == (BillingPlan.TEAM, 6)
        assert account.comp_terms_id is None
        assert effects.audit_actions() == [
            Action.BILLING_COMP_EXPIRED,
            Action.SYSTEM_BILLING_COMP_EXPIRED,
        ]
        assert "design partner" not in repr(effects.audit.await_args_list[0].kwargs["details"])

    @pytest.mark.parametrize("comp_until", [None, NOW + timedelta(days=1)])
    async def test_a_comp_still_in_force_is_left_alone(
        self, effects: Effects, comp_until: datetime | None
    ) -> None:
        account = _account(comp_plan=BillingPlan.TEAM, comp_seats=5, comp_until=comp_until)

        assert await stage_comp_expiry(MagicMock(), account, NOW) is False

        assert account.comp_plan is BillingPlan.TEAM
        effects.caps.assert_not_awaited()
        effects.audit.assert_not_awaited()


class TestPriceAndPin:
    def test_the_item_price_and_its_amount_are_read(self) -> None:
        price = {"id": "price_team", "lookup_key": "uniffy_team_monthly", "unit_amount": 700}

        state = parse_subscription(_subscription(price=price))

        assert (state.price_id, state.unit_amount) == ("price_team", 700)

    async def test_the_price_is_recorded_and_the_pin_sees_what_was_held(
        self, effects: Effects
    ) -> None:
        account = _account()
        price = {"id": "price_team_v2", "lookup_key": "uniffy_team_monthly", "unit_amount": 800}

        await stage_subscription(
            MagicMock(), account, _subscription(price=price), NOW, source=SyncSource.WEBHOOK
        )

        assert (account.stripe_price_id, account.unit_amount) == ("price_team_v2", 800)
        effects.pin.assert_called_once()
        assert effects.pin.call_args.args[1] is account
        assert effects.pin.call_args.kwargs == {
            "held_plan": BillingPlan.FREE,
            "held_subscription_id": None,
        }

    async def test_one_terms_book_serves_the_whole_apply(self, effects: Effects) -> None:
        account = _account()
        book = build_terms_book(())
        with patch(f"{_MODULE}.load_account_terms", AsyncMock(return_value=book)) as load:
            await stage_subscription(
                MagicMock(), account, _subscription(), NOW, source=SyncSource.WEBHOOK, book=book
            )
            load.assert_not_awaited()

            await stage_subscription(
                MagicMock(), account, _subscription(quantity=8), NOW, source=SyncSource.WEBHOOK
            )

        load.assert_awaited_once()
        assert effects.pin.call_args.args[0] is book

    async def test_a_book_without_the_account_s_pin_is_not_trusted(self, effects: Effects) -> None:
        pinned = terms_version(BillingPlan.TEAM, 1)
        account = _account(terms_id=pinned.id)
        loaded = build_terms_book([pinned])
        with patch(f"{_MODULE}.load_account_terms", AsyncMock(return_value=loaded)) as load:
            await stage_subscription(
                MagicMock(),
                account,
                _subscription(),
                NOW,
                source=SyncSource.WEBHOOK,
                book=build_terms_book(()),
            )

        load.assert_awaited_once()
        assert effects.pin.call_args.args[0] is loaded

    async def test_a_gone_subscription_pins_from_the_one_held(self, effects: Effects) -> None:
        account = _account(
            stripe_subscription_id="sub_1", plan=BillingPlan.TEAM, status=BillingStatus.ACTIVE
        )

        await stage_subscription_gone(MagicMock(), account, NOW, source=SyncSource.OWNER)

        assert effects.pin.call_args.kwargs == {
            "held_plan": BillingPlan.TEAM,
            "held_subscription_id": "sub_1",
        }

    async def test_applying_the_current_terms_cuts_the_caps_and_says_so_in_the_move_row(
        self, effects: Effects, stored_terms: list[TermsVersion]
    ) -> None:
        raised = terms_version(BillingPlan.TEAM, 1, storage_gib=300)
        cut = terms_version(BillingPlan.TEAM, 2, storage_gib=250)
        stored_terms.extend([raised, cut])
        price = {"id": "price_a", "lookup_key": "uniffy_team_monthly", "unit_amount": 700}
        account = _account(
            stripe_subscription_id="sub_1",
            plan=BillingPlan.TEAM,
            status=BillingStatus.ACTIVE,
            seats=7,
            terms_id=raised.id,
            stripe_price_id="price_a",
            unit_amount=700,
        )

        def pin_current(book: Any, held: BillingAccount) -> None:
            held.terms_id = cut.id

        with patch(f"{_MODULE}.pin_current_terms", MagicMock(side_effect=pin_current)):
            await stage_subscription(
                MagicMock(),
                account,
                _subscription(price=price),
                NOW,
                source=SyncSource.OPERATOR,
                operator_change=OperatorChange(
                    tenant_action=Action.BILLING_PRICE_MOVED,
                    platform_action=Action.SYSTEM_BILLING_PRICE_MOVED,
                    reason="new limits",
                ),
                apply_current_terms=True,
            )

        assert effects.caps.await_args.args[2].storage_quota_bytes == 7 * 250 * GIB
        assert effects.audit_actions() == [
            Action.BILLING_PRICE_MOVED,
            Action.SYSTEM_BILLING_PRICE_MOVED,
        ]
        details = effects.audit.await_args_list[0].kwargs["details"]
        assert (
            details["applied_current_terms"],
            details["previous_terms_version"],
            details["terms_version"],
        ) == (True, 1, 2)

    async def test_without_the_choice_the_same_price_change_keeps_caps_and_terms(
        self, effects: Effects, stored_terms: list[TermsVersion]
    ) -> None:
        raised = terms_version(BillingPlan.TEAM, 1, storage_gib=300)
        stored_terms.extend([raised, terms_version(BillingPlan.TEAM, 2, storage_gib=250)])
        moved = {"id": "price_b", "lookup_key": "uniffy_team_monthly", "unit_amount": 800}
        account = _account(
            stripe_subscription_id="sub_1",
            plan=BillingPlan.TEAM,
            status=BillingStatus.ACTIVE,
            seats=7,
            terms_id=raised.id,
            stripe_price_id="price_a",
            unit_amount=700,
        )

        await stage_subscription(
            MagicMock(), account, _subscription(price=moved), NOW, source=SyncSource.WEBHOOK
        )

        assert account.terms_id == raised.id
        effects.caps.assert_not_awaited()
        assert "applied_current_terms" not in effects.audit.await_args_list[0].kwargs["details"]

    async def test_a_move_to_another_price_is_audited_and_its_first_record_is_not(
        self, effects: Effects
    ) -> None:
        account = _account()
        first = {"id": "price_a", "lookup_key": "uniffy_team_monthly", "unit_amount": 700}
        await stage_subscription(
            MagicMock(), account, _subscription(price=first), NOW, source=SyncSource.WEBHOOK
        )
        account.stripe_price_id = None
        effects.audit.reset_mock()

        await stage_subscription(
            MagicMock(), account, _subscription(price=first), NOW, source=SyncSource.WEBHOOK
        )
        effects.audit.assert_not_awaited()

        moved = {"id": "price_b", "lookup_key": "uniffy_team_monthly", "unit_amount": 650}
        await stage_subscription(
            MagicMock(), account, _subscription(price=moved), NOW, source=SyncSource.WEBHOOK
        )
        tenant = effects.audit.await_args_list[0].kwargs["details"]
        assert (tenant["unit_amount"], tenant["previous_unit_amount"]) == (650, 700)

    async def test_an_operator_move_audits_as_its_own_pair_with_the_reason_on_the_system_row(
        self, effects: Effects
    ) -> None:
        account = _account()
        first = {"id": "price_a", "lookup_key": "uniffy_team_monthly", "unit_amount": 700}
        await stage_subscription(
            MagicMock(), account, _subscription(price=first), NOW, source=SyncSource.WEBHOOK
        )
        effects.audit.reset_mock()

        moved = {"id": "price_b", "metadata": {"uniffy_plan": "TEAM"}, "unit_amount": 500}
        await stage_subscription(
            MagicMock(),
            account,
            _subscription(price=moved),
            NOW,
            source=SyncSource.OPERATOR,
            operator_change=OperatorChange(
                tenant_action=Action.BILLING_PRICE_MOVED,
                platform_action=Action.SYSTEM_BILLING_PRICE_MOVED,
                reason="partner price",
            ),
        )

        assert effects.audit_actions() == [
            Action.BILLING_PRICE_MOVED,
            Action.SYSTEM_BILLING_PRICE_MOVED,
        ]
        tenant, platform = (call.kwargs["details"] for call in effects.audit.await_args_list)
        assert "reason" not in tenant
        assert tenant["source"] == SyncSource.OPERATOR.value
        assert platform == {**tenant, "reason": "partner price"}


class TestSpecialTermsExpiry:
    async def test_lapsed_special_terms_clear_and_the_caps_fall_back(self, effects: Effects) -> None:
        account = _account(
            special_extra_members=20,
            special_extra_storage_gib=500,
            special_until=NOW - timedelta(minutes=1),
            special_reason="launch partner",
            special_set_by_user_id=generate_id(),
            special_set_at=NOW - timedelta(days=30),
        )

        assert await stage_special_terms_expiry(MagicMock(), account, NOW) is True

        assert account.special_extra_members is None
        assert account.special_reason is None
        assert account.special_until is None
        entitlement = effects.caps.await_args.args[2]
        assert (entitlement.max_members, entitlement.source) == (5, EntitlementSource.FREE)
        assert effects.audit_actions() == [
            Action.BILLING_SPECIAL_TERMS_EXPIRED,
            Action.SYSTEM_BILLING_SPECIAL_TERMS_EXPIRED,
        ]
        details = effects.audit.await_args_list[0].kwargs["details"]
        assert details["extra_members"] == 20
        assert "launch partner" not in repr(details)
        assert effects.audit.await_args_list[1].kwargs["details"]["reason"] == "launch partner"

    @pytest.mark.parametrize("until", [None, NOW + timedelta(days=1)])
    async def test_special_terms_still_in_force_are_left_alone(
        self, effects: Effects, until: datetime | None
    ) -> None:
        account = _account(special_extra_members=3, special_until=until)

        assert await stage_special_terms_expiry(MagicMock(), account, NOW) is False

        assert account.special_extra_members == 3
        effects.caps.assert_not_awaited()
