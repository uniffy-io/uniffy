"""The shipped plan catalog loads, and a malformed edit fails at load instead of at checkout."""

from dataclasses import replace
from pathlib import Path

import pytest

from uniffy.core.json_codec import dumps_bytes, loads
from uniffy.core.models.billing import BillingPlan
from uniffy.domains.billing.catalog import (
    _PLANS_PATH,
    BILLING_CATALOG,
    FREE_PLAN_ID,
    GIB,
    MAX_MEMBER_CAP,
    MAX_SEATS,
    MAX_STORAGE_GIB,
    MAX_UNIT_AMOUNT,
    PlanTermsError,
    SeatRange,
    load_billing_catalog,
    plan_below_free,
    raises_a_cap,
    validate_plan_terms,
)


def _write(tmp_path: Path, mutate) -> Path:
    raw = loads(_PLANS_PATH.read_bytes())
    mutate(raw)
    path = tmp_path / "plans.json"
    path.write_bytes(dumps_bytes(raw))
    return path


class TestShippedCatalog:
    def test_every_plan_is_present_once(self) -> None:
        assert sorted(spec.plan for spec in BILLING_CATALOG.plans) == sorted(BillingPlan)

    def test_paid_plans_sell_per_seat_through_a_lookup_key(self) -> None:
        for spec in BILLING_CATALOG.self_serve:
            assert spec.sold_per_seat
            assert spec.lookup_key is not None
            assert BILLING_CATALOG.by_lookup_key(spec.lookup_key) is spec
        assert set(BILLING_CATALOG.lookup_keys) == {
            spec.lookup_key for spec in BILLING_CATALOG.self_serve
        }
        assert BILLING_CATALOG.paid == BILLING_CATALOG.self_serve

    def test_free_ships_a_fixed_cap_with_flat_storage(self) -> None:
        free = BILLING_CATALOG.plan(BillingPlan.FREE)

        assert free.self_serve is False
        assert free.sold_per_seat is False
        assert free.defaults.seat_range is None
        assert free.defaults.unit_amount is None
        assert free.defaults.max_members(None) == 5
        assert free.defaults.storage_quota_bytes(None) == 10 * GIB

    def test_paid_plans_ship_from_five_seats(self) -> None:
        team = BILLING_CATALOG.plan(BillingPlan.TEAM).defaults
        business = BILLING_CATALOG.plan(BillingPlan.BUSINESS).defaults

        assert team.seat_range == SeatRange(5, 50)
        assert business.seat_range == SeatRange(5, 500)
        assert 4 not in team.seat_range
        assert 5 in team.seat_range
        assert 51 not in team.seat_range
        assert (team.unit_amount, business.unit_amount) == (700, 1500)

    def test_paid_caps_scale_with_seats(self) -> None:
        team = BILLING_CATALOG.plan(BillingPlan.TEAM).defaults

        assert team.max_members(7) == 7
        assert team.storage_quota_bytes(7) == 7 * 250 * GIB

    def test_plans_rank_from_the_lowest_tier(self) -> None:
        ranks = [BILLING_CATALOG.rank(spec.plan) for spec in BILLING_CATALOG.plans]

        assert ranks == sorted(ranks)
        assert BILLING_CATALOG.rank(BillingPlan.FREE) < BILLING_CATALOG.rank(BillingPlan.BUSINESS)

    def test_organizations_start_on_the_free_plan_label(self) -> None:
        assert BILLING_CATALOG.plan(BillingPlan.FREE).id == FREE_PLAN_ID


class TestTermsBounds:
    @pytest.mark.parametrize(
        ("changes", "field"),
        [
            ({"unit_amount": 0}, "unit_amount"),
            ({"unit_amount": None}, "unit_amount"),
            ({"min_seats": 0}, "min_seats"),
            ({"min_seats": 6, "max_seats": 5}, "min_seats"),
            ({"min_seats": None, "max_seats": None}, "min_seats"),
            ({"member_cap": 5}, "member_cap"),
            ({"storage_gib": -1}, "storage_gib"),
        ],
    )
    def test_a_paid_plan_needs_a_price_and_a_seat_range(
        self, changes: dict[str, object], field: str
    ) -> None:
        spec = BILLING_CATALOG.plan(BillingPlan.TEAM)

        with pytest.raises(PlanTermsError) as refused:
            validate_plan_terms(spec, replace(spec.defaults, **changes), currency="eur")

        assert refused.value.field == field

    @pytest.mark.parametrize(
        ("changes", "field"),
        [
            ({"unit_amount": 100}, "unit_amount"),
            ({"min_seats": 1, "max_seats": 5}, "min_seats"),
            ({"member_cap": 0}, "member_cap"),
            ({"member_cap": None}, "member_cap"),
            ({"storage_per_seat": True}, "storage_per_seat"),
        ],
    )
    def test_free_has_no_price_no_seat_range_and_a_member_cap(
        self, changes: dict[str, object], field: str
    ) -> None:
        spec = BILLING_CATALOG.plan(BillingPlan.FREE)

        with pytest.raises(PlanTermsError) as refused:
            validate_plan_terms(spec, replace(spec.defaults, **changes), currency="eur")

        assert refused.value.field == field

    def test_the_shipped_terms_meet_their_bounds(self) -> None:
        for spec in BILLING_CATALOG.plans:
            validate_plan_terms(spec, spec.defaults, currency="eur")

    @pytest.mark.parametrize(
        ("plan", "changes", "field", "message"),
        [
            (
                BillingPlan.TEAM,
                {"storage_gib": MAX_STORAGE_GIB + 1},
                "storage_gib",
                "Storage per seat can be at most 65,536 GiB.",
            ),
            (
                BillingPlan.FREE,
                {"storage_gib": MAX_STORAGE_GIB + 1},
                "storage_gib",
                "Storage can be at most 65,536 GiB.",
            ),
            (
                BillingPlan.TEAM,
                {"min_seats": MAX_SEATS + 1, "max_seats": MAX_SEATS + 1},
                "min_seats",
                "The minimum can be at most 100,000 seats.",
            ),
            (
                BillingPlan.TEAM,
                {"max_seats": MAX_SEATS + 1},
                "max_seats",
                "The maximum can be at most 100,000 seats.",
            ),
            (
                BillingPlan.FREE,
                {"member_cap": MAX_MEMBER_CAP + 1},
                "member_cap",
                "The member cap can be at most 100,000 members.",
            ),
            (
                BillingPlan.TEAM,
                {"unit_amount": MAX_UNIT_AMOUNT + 1},
                "unit_amount",
                "A price can be at most 999,999.99 EUR per seat.",
            ),
        ],
    )
    def test_a_term_past_its_ceiling_is_refused_in_plain_words(
        self, plan: BillingPlan, changes: dict[str, object], field: str, message: str
    ) -> None:
        spec = BILLING_CATALOG.plan(plan)

        with pytest.raises(PlanTermsError) as refused:
            validate_plan_terms(spec, replace(spec.defaults, **changes), currency="eur")

        assert (refused.value.field, str(refused.value)) == (field, message)

    def test_every_term_at_its_ceiling_is_accepted(self) -> None:
        team = BILLING_CATALOG.plan(BillingPlan.TEAM)
        free = BILLING_CATALOG.plan(BillingPlan.FREE)
        widest = replace(
            team.defaults,
            unit_amount=MAX_UNIT_AMOUNT,
            min_seats=MAX_SEATS,
            max_seats=MAX_SEATS,
            storage_gib=MAX_STORAGE_GIB,
        )

        validate_plan_terms(team, widest, currency="eur")
        validate_plan_terms(
            free,
            replace(free.defaults, member_cap=MAX_MEMBER_CAP, storage_gib=MAX_STORAGE_GIB),
            currency="eur",
        )
        # The largest pooled quota still fits the bigint column.
        assert widest.storage_quota_bytes(MAX_SEATS) < 2**63


class TestRaisesACap:
    TEAM = BILLING_CATALOG.plan(BillingPlan.TEAM).defaults
    FREE = BILLING_CATALOG.plan(BillingPlan.FREE).defaults

    @pytest.mark.parametrize(
        "changes",
        [
            {"storage_gib": 300},
            {"min_seats": 6},
            {"storage_per_seat": False, "storage_gib": 2000},
        ],
        ids=["storage", "higher_minimum", "flat_storage_above_small_pools"],
    )
    def test_more_of_a_cap_at_some_seat_count_is_a_raise(self, changes: dict[str, object]) -> None:
        assert raises_a_cap(self.TEAM, replace(self.TEAM, **changes)) is True

    @pytest.mark.parametrize(
        "changes",
        [
            {"min_seats": 3},
            {"max_seats": 80},
            {"unit_amount": 900},
            {"storage_gib": 200},
            {},
        ],
        ids=["lower_minimum", "higher_maximum", "price", "cut", "same"],
    )
    def test_a_wider_range_a_price_or_a_cut_raises_nothing(self, changes: dict[str, object]) -> None:
        assert raises_a_cap(self.TEAM, replace(self.TEAM, **changes)) is False

    def test_free_raises_on_members_or_storage(self) -> None:
        assert raises_a_cap(self.FREE, replace(self.FREE, member_cap=6)) is True
        assert raises_a_cap(self.FREE, replace(self.FREE, storage_gib=20)) is True
        assert raises_a_cap(self.FREE, replace(self.FREE, member_cap=4, storage_gib=8)) is False


class TestMalformedCatalog:
    def test_a_missing_plan_fails(self, tmp_path: Path) -> None:
        path = _write(tmp_path, lambda raw: raw["plans"].pop())

        with pytest.raises(ValueError, match="exactly once"):
            load_billing_catalog(path)

    def test_a_self_serve_plan_without_seats_fails(self, tmp_path: Path) -> None:
        def mutate(raw: dict) -> None:
            raw["plans"][1]["min_seats"] = 0

        with pytest.raises(ValueError, match="at least 1 seat"):
            load_billing_catalog(_write(tmp_path, mutate))

    def test_a_negative_amount_fails(self, tmp_path: Path) -> None:
        def mutate(raw: dict) -> None:
            raw["plans"][2]["unit_amount"] = -1

        with pytest.raises(ValueError, match="unit_amount"):
            load_billing_catalog(_write(tmp_path, mutate))


class TestNoPlanBelowFree:
    def test_a_paid_minimum_under_the_free_member_cap_fails(self, tmp_path: Path) -> None:
        def mutate(raw: dict) -> None:
            raw["plans"][1]["min_seats"] = 4

        with pytest.raises(ValueError, match="plan 'team' at its minimum"):
            load_billing_catalog(_write(tmp_path, mutate))

    def test_a_paid_minimum_under_the_free_storage_fails(self, tmp_path: Path) -> None:
        def mutate(raw: dict) -> None:
            raw["plans"][2]["storage_gib"] = 1

        with pytest.raises(ValueError, match="plan 'business' at its minimum"):
            load_billing_catalog(_write(tmp_path, mutate))

    def test_a_raised_free_cap_fails_against_the_paid_minimum(self, tmp_path: Path) -> None:
        def mutate(raw: dict) -> None:
            raw["plans"][0]["member_cap"] = 6

        with pytest.raises(ValueError, match="plan 'team' at its minimum"):
            load_billing_catalog(_write(tmp_path, mutate))

    def test_a_paid_minimum_equal_to_free_loads(self, tmp_path: Path) -> None:
        catalog = load_billing_catalog(_write(tmp_path, lambda raw: None))

        team = catalog.plan(BillingPlan.TEAM).defaults
        free = catalog.plan(BillingPlan.FREE).defaults
        assert team.max_members(team.min_seats) == free.max_members(None)

    def test_the_floor_check_names_the_plan_that_falls_below(self) -> None:
        terms = {spec.plan: spec.defaults for spec in BILLING_CATALOG.plans}
        assert plan_below_free(terms) is None

        terms[BillingPlan.BUSINESS] = replace(terms[BillingPlan.BUSINESS], storage_gib=1)
        assert plan_below_free(terms) is BillingPlan.BUSINESS
