"""An organization's terms pin moves only at a purchase, at a comp, when a subscription ends and
when an operator applies the current terms.
"""

from typing import Any

import pytest

from uniffy.core.models.billing import BillingAccount, BillingPlan, BillingStatus
from uniffy.core.types import generate_id
from uniffy.domains.billing.pins import (
    fill_missing_pins,
    pin_comp_terms,
    pin_current_terms,
    pin_subscription_terms,
    pinned_plan,
)
from uniffy.domains.billing.terms import build_terms_book
from uniffy.tests.unit.billing.fakes import terms_version

TEAM_V1 = terms_version(BillingPlan.TEAM, 1)
TEAM_V2 = terms_version(BillingPlan.TEAM, 2, storage_gib=100)
BUSINESS_V1 = terms_version(BillingPlan.BUSINESS, 1)
FREE_V1 = terms_version(BillingPlan.FREE, 1)
FREE_V2 = terms_version(BillingPlan.FREE, 2)
BOOK = build_terms_book([TEAM_V1, TEAM_V2, BUSINESS_V1, FREE_V1, FREE_V2])
HELD = "sub_held"


def _team(**fields: Any) -> BillingAccount:
    values: dict[str, Any] = {
        "organization_id": generate_id(),
        "plan": BillingPlan.TEAM,
        "status": BillingStatus.ACTIVE,
        "seats": 5,
        "stripe_subscription_id": HELD,
    }
    values.update(fields)
    return BillingAccount(**values)


def _pin(account: BillingAccount, held_plan: BillingPlan, held: str | None = HELD) -> None:
    pin_subscription_terms(BOOK, account, held_plan=held_plan, held_subscription_id=held)


class TestSubscriptionPin:
    def test_a_new_price_on_the_same_subscription_keeps_the_pin(self) -> None:
        # The subscription now pays the current version's own price; the limits stay.
        account = _team(terms_id=TEAM_V1.id, stripe_price_id="price_team_v2", unit_amount=800)

        _pin(account, BillingPlan.TEAM)

        assert account.terms_id == TEAM_V1.id

    def test_a_seat_change_keeps_the_pin(self) -> None:
        account = _team(seats=9, terms_id=TEAM_V1.id)

        _pin(account, BillingPlan.TEAM)

        assert account.terms_id == TEAM_V1.id

    def test_a_first_subscription_pins_the_current_version(self) -> None:
        account = _team(terms_id=FREE_V1.id)

        _pin(account, BillingPlan.FREE, held=None)

        assert account.terms_id == TEAM_V2.id

    def test_a_new_subscription_on_the_same_plan_pins_the_current_version(self) -> None:
        account = _team(terms_id=TEAM_V1.id, stripe_subscription_id="sub_new")

        _pin(account, BillingPlan.TEAM)

        assert account.terms_id == TEAM_V2.id

    def test_a_switch_to_another_plan_pins_its_current_version(self) -> None:
        account = _team(terms_id=BUSINESS_V1.id)

        _pin(account, BillingPlan.BUSINESS)

        assert account.terms_id == TEAM_V2.id

    def test_a_pin_of_another_plan_moves_to_the_current_version(self) -> None:
        account = _team(terms_id=FREE_V1.id)

        _pin(account, BillingPlan.TEAM)

        assert account.terms_id == TEAM_V2.id

    @pytest.mark.parametrize(
        "status", [BillingStatus.UNPAID, BillingStatus.PAUSED, BillingStatus.INCOMPLETE]
    )
    def test_a_payment_that_fails_keeps_the_pin(self, status: BillingStatus) -> None:
        account = _team(status=status, terms_id=TEAM_V1.id)

        _pin(account, BillingPlan.TEAM)

        assert account.terms_id == TEAM_V1.id

    def test_a_payment_that_recovers_keeps_the_terms_it_bought(self) -> None:
        # ACTIVE, then UNPAID, then ACTIVE again on the same subscription: no cut applies.
        account = _team(terms_id=TEAM_V1.id)
        account.status = BillingStatus.UNPAID
        _pin(account, BillingPlan.TEAM)
        account.status = BillingStatus.ACTIVE
        _pin(account, BillingPlan.TEAM)

        assert account.terms_id == TEAM_V1.id

    @pytest.mark.parametrize("status", [BillingStatus.CANCELED, BillingStatus.INCOMPLETE_EXPIRED])
    def test_an_ended_subscription_pins_the_current_free_version(
        self, status: BillingStatus
    ) -> None:
        account = _team(status=status, terms_id=TEAM_V1.id)

        _pin(account, BillingPlan.TEAM)

        assert account.terms_id == FREE_V2.id

    def test_staying_on_free_keeps_the_free_pin_whatever_the_subscription(self) -> None:
        account = BillingAccount(
            organization_id=generate_id(),
            status=BillingStatus.INCOMPLETE,
            stripe_subscription_id="sub_new",
            terms_id=FREE_V1.id,
        )

        _pin(account, BillingPlan.FREE, held="sub_canceled")

        assert account.terms_id == FREE_V1.id

    def test_applying_the_current_terms_pins_the_current_version(self) -> None:
        account = _team(terms_id=TEAM_V1.id, status=BillingStatus.PAST_DUE)

        pin_current_terms(BOOK, account)

        assert account.terms_id == TEAM_V2.id


class TestPinnedPlan:
    @pytest.mark.parametrize(
        ("fields", "plan"),
        [
            ({}, BillingPlan.TEAM),
            ({"status": BillingStatus.UNPAID}, BillingPlan.TEAM),
            ({"status": BillingStatus.CANCELED}, BillingPlan.FREE),
            ({"stripe_subscription_id": None, "status": BillingStatus.NONE}, BillingPlan.FREE),
        ],
        ids=["active", "unpaid", "ended", "none"],
    )
    def test_the_pin_follows_a_subscription_stripe_can_still_collect_on(
        self, fields: dict[str, Any], plan: BillingPlan
    ) -> None:
        assert pinned_plan(_team(**fields)) is plan


class TestCompPin:
    def test_a_comp_pins_the_version_current_when_it_is_set(self) -> None:
        account = _team(comp_plan=BillingPlan.TEAM, comp_seats=10)

        pin_comp_terms(BOOK, account)

        assert account.comp_terms_id == TEAM_V2.id

    def test_no_comp_holds_no_pin(self) -> None:
        account = _team(comp_terms_id=TEAM_V1.id)

        pin_comp_terms(BOOK, account)

        assert account.comp_terms_id is None


class TestFillMissingPins:
    def test_missing_and_stray_pins_take_the_current_version(self) -> None:
        free_old = terms_version(BillingPlan.FREE, 1)
        team_old = terms_version(BillingPlan.TEAM, 1)
        team_new = terms_version(BillingPlan.TEAM, 2)
        book = build_terms_book([free_old, team_old, team_new])
        unpinned = _team()
        stray = _team(terms_id=free_old.id, comp_plan=BillingPlan.TEAM, comp_seats=6)

        assert fill_missing_pins(book, unpinned) is True
        assert fill_missing_pins(book, stray) is True

        assert unpinned.terms_id == team_new.id
        assert (stray.terms_id, stray.comp_terms_id) == (team_new.id, team_new.id)

    def test_an_older_version_of_the_held_plan_is_kept(self) -> None:
        team_old = terms_version(BillingPlan.TEAM, 1)
        book = build_terms_book([team_old, terms_version(BillingPlan.TEAM, 2)])
        account = _team(terms_id=team_old.id)

        assert fill_missing_pins(book, account) is False
        assert account.terms_id == team_old.id

    def test_an_unpaid_subscription_keeps_its_paid_pin_through_a_sweep(self) -> None:
        account = _team(status=BillingStatus.UNPAID, terms_id=TEAM_V1.id)

        assert fill_missing_pins(BOOK, account) is False
        assert account.terms_id == TEAM_V1.id

    def test_a_plan_with_no_stored_version_leaves_the_pin_empty(self) -> None:
        account = _team()

        assert fill_missing_pins(build_terms_book(()), account) is False
        assert account.terms_id is None
