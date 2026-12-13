"""Billing state resolves to one plan under versioned terms, and only an enabled deployment
writes caps from it.
"""

from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from uniffy.core.models.billing import BillingAccount, BillingPlan, BillingStatus
from uniffy.core.types import generate_id
from uniffy.domains.billing.catalog import GIB, SeatRange
from uniffy.domains.billing.entitlements import (
    EntitlementSource,
    account_seat_range,
    caps_in_line,
    entitlement_for,
    lock_plan_storage_cap,
    plan_storage_quota_bytes,
    require_storage_quota_within_plan,
    resolve_entitlement,
    stage_billing_caps,
    stage_new_organization_caps,
)
from uniffy.domains.billing.errors import BillingDisabledError, BillingStorageQuotaLockedError
from uniffy.domains.billing.terms import TermsBook, TermsVersion, build_terms_book
from uniffy.tests.unit.billing.fakes import terms_version

_MODULE = "uniffy.domains.billing.entitlements"
NOW = datetime(2026, 12, 11, 12, 0, tzinfo=UTC)
SHIPPED = build_terms_book(())


def _account(**fields: object) -> BillingAccount:
    return BillingAccount(organization_id=generate_id(), **fields)


def _book(*versions: TermsVersion) -> TermsBook:
    return build_terms_book(versions)


@pytest.fixture
def upgrade_marker() -> Iterator[AsyncMock]:
    with patch(f"{_MODULE}.stage_org_creation_upgraded", new=AsyncMock()) as marker:
        yield marker


@pytest.fixture
def cap_writers(upgrade_marker: AsyncMock) -> Iterator[tuple[AsyncMock, AsyncMock]]:
    with (
        patch(f"{_MODULE}.stage_organization_caps", new=AsyncMock()) as org_caps,
        patch(f"{_MODULE}.stage_org_storage_cap", new=AsyncMock()) as storage_cap,
    ):
        yield org_caps, storage_cap


class TestResolveEntitlement:
    def test_no_account_is_free(self) -> None:
        entitlement = resolve_entitlement(SHIPPED, None, NOW)

        assert entitlement.plan is BillingPlan.FREE
        assert entitlement.source is EntitlementSource.FREE
        assert entitlement.seats is None
        assert entitlement.max_members == 5
        assert entitlement.storage_quota_bytes == 10 * GIB
        assert entitlement.plan_id == "free"

    @pytest.mark.parametrize(
        "status", [BillingStatus.ACTIVE, BillingStatus.TRIALING, BillingStatus.PAST_DUE]
    )
    def test_a_live_subscription_holds_its_plan(self, status: BillingStatus) -> None:
        account = _account(plan=BillingPlan.TEAM, status=status, seats=12)

        entitlement = resolve_entitlement(SHIPPED, account, NOW)

        assert entitlement.plan is BillingPlan.TEAM
        assert entitlement.source is EntitlementSource.SUBSCRIPTION
        assert entitlement.max_members == 12
        assert entitlement.storage_quota_bytes == 12 * 250 * GIB

    @pytest.mark.parametrize(
        "status",
        [
            BillingStatus.CANCELED,
            BillingStatus.UNPAID,
            BillingStatus.INCOMPLETE,
            BillingStatus.INCOMPLETE_EXPIRED,
            BillingStatus.PAUSED,
            BillingStatus.NONE,
        ],
    )
    def test_a_lapsed_subscription_falls_back_to_free(self, status: BillingStatus) -> None:
        account = _account(plan=BillingPlan.BUSINESS, status=status, seats=40)

        assert resolve_entitlement(SHIPPED, account, NOW).plan is BillingPlan.FREE

    def test_a_larger_comp_keeps_its_caps_beside_a_subscription(self) -> None:
        account = _account(
            plan=BillingPlan.TEAM,
            status=BillingStatus.ACTIVE,
            seats=5,
            comp_plan=BillingPlan.BUSINESS,
            comp_seats=100,
            comp_until=NOW + timedelta(days=30),
        )

        entitlement = resolve_entitlement(SHIPPED, account, NOW)

        assert entitlement.plan is BillingPlan.BUSINESS
        assert entitlement.source is EntitlementSource.COMP_AND_SUBSCRIPTION
        assert (entitlement.seats, entitlement.max_members) == (100, 100)
        assert entitlement.storage_quota_bytes == 100 * 1024 * GIB

    def test_seats_paid_beyond_a_comp_raise_the_caps(self) -> None:
        account = _account(
            plan=BillingPlan.TEAM,
            status=BillingStatus.ACTIVE,
            seats=25,
            comp_plan=BillingPlan.TEAM,
            comp_seats=10,
        )

        entitlement = resolve_entitlement(SHIPPED, account, NOW)

        assert (entitlement.plan, entitlement.seats, entitlement.max_members) == (
            BillingPlan.TEAM,
            25,
            25,
        )
        assert entitlement.storage_quota_bytes == 25 * 250 * GIB

    def test_each_cap_takes_the_larger_side_under_the_higher_plan(self) -> None:
        # The comp has the higher plan, the subscription more seats and more pooled storage.
        account = _account(
            plan=BillingPlan.TEAM,
            status=BillingStatus.PAST_DUE,
            seats=25,
            comp_plan=BillingPlan.BUSINESS,
            comp_seats=5,
        )

        entitlement = resolve_entitlement(SHIPPED, account, NOW)

        assert entitlement.plan is BillingPlan.BUSINESS
        assert entitlement.plan_id == "business"
        assert entitlement.max_members == 25
        assert entitlement.storage_quota_bytes == 25 * 250 * GIB

    def test_a_comp_beside_a_lapsed_subscription_stands_alone(self) -> None:
        account = _account(
            plan=BillingPlan.BUSINESS,
            status=BillingStatus.UNPAID,
            seats=40,
            comp_plan=BillingPlan.TEAM,
            comp_seats=10,
        )

        entitlement = resolve_entitlement(SHIPPED, account, NOW)

        assert entitlement.source is EntitlementSource.COMP
        assert (entitlement.plan, entitlement.max_members) == (BillingPlan.TEAM, 10)

    def test_only_the_caps_decide_whether_they_change(self) -> None:
        comp_only = resolve_entitlement(
            SHIPPED, _account(comp_plan=BillingPlan.BUSINESS, comp_seats=50), NOW
        )
        with_subscription = resolve_entitlement(
            SHIPPED,
            _account(
                plan=BillingPlan.TEAM,
                status=BillingStatus.ACTIVE,
                seats=7,
                comp_plan=BillingPlan.BUSINESS,
                comp_seats=50,
            ),
            NOW,
        )

        assert comp_only.source is not with_subscription.source
        assert comp_only.same_caps(with_subscription)
        assert not comp_only.same_caps(resolve_entitlement(SHIPPED, None, NOW))

    def test_a_comp_without_an_end_date_stays_active(self) -> None:
        account = _account(comp_plan=BillingPlan.TEAM, comp_seats=20)

        assert resolve_entitlement(SHIPPED, account, NOW).source is EntitlementSource.COMP

    def test_an_expired_comp_is_ignored(self) -> None:
        account = _account(
            plan=BillingPlan.TEAM,
            status=BillingStatus.ACTIVE,
            seats=5,
            comp_plan=BillingPlan.BUSINESS,
            comp_seats=100,
            comp_until=NOW - timedelta(seconds=1),
        )

        entitlement = resolve_entitlement(SHIPPED, account, NOW)

        assert entitlement.source is EntitlementSource.SUBSCRIPTION
        assert entitlement.max_members == 5

    def test_a_paid_plan_without_seats_bills_its_minimum(self) -> None:
        account = _account(plan=BillingPlan.TEAM, status=BillingStatus.ACTIVE, seats=None)

        entitlement = resolve_entitlement(SHIPPED, account, NOW)

        assert entitlement.seats == 5
        assert entitlement.max_members == 5


class TestPinnedTerms:
    def test_a_raise_reaches_an_organization_pinned_to_older_terms(self) -> None:
        old = terms_version(BillingPlan.TEAM, 1)
        raised = terms_version(BillingPlan.TEAM, 2, storage_gib=300)
        account = _account(
            plan=BillingPlan.TEAM, status=BillingStatus.ACTIVE, seats=6, terms_id=old.id
        )

        entitlement = resolve_entitlement(_book(old, raised), account, NOW)

        assert entitlement.storage_quota_bytes == 6 * 300 * GIB

    def test_a_cut_leaves_an_organization_pinned_to_older_terms_alone(self) -> None:
        old = terms_version(BillingPlan.TEAM, 1)
        cut = terms_version(BillingPlan.TEAM, 2, storage_gib=100)
        book = _book(old, cut)
        pinned = _account(
            plan=BillingPlan.TEAM, status=BillingStatus.ACTIVE, seats=6, terms_id=old.id
        )
        fresh = _account(
            plan=BillingPlan.TEAM, status=BillingStatus.ACTIVE, seats=6, terms_id=cut.id
        )

        assert resolve_entitlement(book, pinned, NOW).storage_quota_bytes == 6 * 250 * GIB
        assert resolve_entitlement(book, fresh, NOW).storage_quota_bytes == 6 * 100 * GIB

    def test_a_raise_stays_through_a_later_cut(self) -> None:
        first = terms_version(BillingPlan.TEAM, 1, storage_gib=250)
        raised = terms_version(BillingPlan.TEAM, 2, storage_gib=300)
        cut = terms_version(BillingPlan.TEAM, 3, storage_gib=250)
        book = _book(first, raised, cut)
        pinned = _account(
            plan=BillingPlan.TEAM, status=BillingStatus.ACTIVE, seats=5, terms_id=first.id
        )
        fresh = _account(
            plan=BillingPlan.TEAM, status=BillingStatus.ACTIVE, seats=5, terms_id=cut.id
        )

        assert resolve_entitlement(book, pinned, NOW).storage_quota_bytes == 5 * 300 * GIB
        assert resolve_entitlement(book, fresh, NOW).storage_quota_bytes == 5 * 250 * GIB

    def test_a_comp_keeps_a_raise_published_after_it_was_set(self) -> None:
        first = terms_version(BillingPlan.BUSINESS, 1, storage_gib=1024)
        raised = terms_version(BillingPlan.BUSINESS, 2, storage_gib=2048)
        cut = terms_version(BillingPlan.BUSINESS, 3, storage_gib=1024)
        account = _account(comp_plan=BillingPlan.BUSINESS, comp_seats=5, comp_terms_id=first.id)

        entitlement = resolve_entitlement(_book(first, raised, cut), account, NOW)

        assert entitlement.storage_quota_bytes == 5 * 2048 * GIB

    def test_free_keeps_a_raise_published_after_its_pin(self) -> None:
        first = terms_version(BillingPlan.FREE, 1, member_cap=5)
        raised = terms_version(BillingPlan.FREE, 2, member_cap=7)
        cut = terms_version(BillingPlan.FREE, 3, member_cap=5)
        account = _account(terms_id=first.id)

        assert resolve_entitlement(_book(first, raised, cut), account, NOW).max_members == 7

    def test_a_version_before_the_pin_counts_for_nothing(self) -> None:
        older = terms_version(BillingPlan.TEAM, 1, storage_gib=400)
        pin = terms_version(BillingPlan.TEAM, 2, storage_gib=250)
        current = terms_version(BillingPlan.TEAM, 3, storage_gib=200)
        account = _account(
            plan=BillingPlan.TEAM, status=BillingStatus.ACTIVE, seats=5, terms_id=pin.id
        )

        entitlement = resolve_entitlement(_book(older, pin, current), account, NOW)

        assert entitlement.storage_quota_bytes == 5 * 250 * GIB

    def test_the_seat_range_spans_every_version_since_the_pin(self) -> None:
        first = terms_version(BillingPlan.TEAM, 1, min_seats=5, max_seats=50)
        widened = terms_version(BillingPlan.TEAM, 2, min_seats=3, max_seats=40)
        current = terms_version(BillingPlan.TEAM, 3, min_seats=10, max_seats=80)
        account = _account(
            plan=BillingPlan.TEAM, status=BillingStatus.ACTIVE, seats=3, terms_id=first.id
        )
        book = _book(first, widened, current)

        assert account_seat_range(book, account, BillingPlan.TEAM, NOW) == SeatRange(3, 80)
        # Each version bills at least its own minimum, so the current one of 10 reaches it.
        assert resolve_entitlement(book, account, NOW).seats == 10

    def test_each_cap_takes_the_larger_of_pinned_and_current(self) -> None:
        # The old Free version had more members, the new one more storage.
        old = terms_version(BillingPlan.FREE, 1, member_cap=8)
        new = terms_version(BillingPlan.FREE, 2, member_cap=5, storage_gib=20)
        account = _account(terms_id=old.id)

        entitlement = resolve_entitlement(_book(old, new), account, NOW)

        assert (entitlement.max_members, entitlement.storage_quota_bytes) == (8, 20 * GIB)

    def test_a_missing_pin_or_one_of_another_plan_reads_current_terms(self) -> None:
        free_old = terms_version(BillingPlan.FREE, 1, member_cap=9)
        team_cut = terms_version(BillingPlan.TEAM, 2, storage_gib=100)
        book = _book(free_old, terms_version(BillingPlan.FREE, 2), team_cut)
        unpinned = _account(plan=BillingPlan.TEAM, status=BillingStatus.ACTIVE, seats=5)
        stray = _account(
            plan=BillingPlan.TEAM, status=BillingStatus.ACTIVE, seats=5, terms_id=free_old.id
        )

        for account in (unpinned, stray):
            assert resolve_entitlement(book, account, NOW).storage_quota_bytes == 5 * 100 * GIB

    def test_a_comp_reads_its_own_pin(self) -> None:
        old = terms_version(BillingPlan.BUSINESS, 1)
        cut = terms_version(BillingPlan.BUSINESS, 2, storage_gib=512)
        account = _account(comp_plan=BillingPlan.BUSINESS, comp_seats=10, comp_terms_id=old.id)

        entitlement = resolve_entitlement(_book(old, cut), account, NOW)

        assert entitlement.storage_quota_bytes == 10 * 1024 * GIB

    def test_the_seat_range_spans_both_versions_and_sets_the_billable_floor(self) -> None:
        old = terms_version(BillingPlan.TEAM, 1, min_seats=3, max_seats=50)
        new = terms_version(BillingPlan.TEAM, 2, min_seats=10, max_seats=80)
        book = _book(old, new)
        pinned = _account(
            plan=BillingPlan.TEAM, status=BillingStatus.ACTIVE, seats=3, terms_id=old.id
        )

        assert account_seat_range(book, pinned, BillingPlan.TEAM, NOW) == SeatRange(3, 80)
        assert resolve_entitlement(book, pinned, NOW).seats == 10
        # Another plan, or none held, reads the current range alone.
        assert account_seat_range(book, None, BillingPlan.TEAM, NOW) == SeatRange(10, 80)
        assert entitlement_for(book, BillingPlan.TEAM, 3, EntitlementSource.COMP).seats == 10

    def test_free_has_no_seat_range(self) -> None:
        assert account_seat_range(SHIPPED, None, BillingPlan.FREE, NOW) is None


class TestSeatFloorPerVersion:
    def test_a_lower_minimum_never_cuts_an_organization_pinned_before_it(self) -> None:
        # A subscription from before the minimum rose pays for two seats.
        first = terms_version(BillingPlan.TEAM, 1, min_seats=8, max_seats=50)
        lowered = terms_version(BillingPlan.TEAM, 2, min_seats=6, max_seats=50)
        account = _account(
            plan=BillingPlan.TEAM, status=BillingStatus.ACTIVE, seats=2, terms_id=first.id
        )

        entitlement = resolve_entitlement(_book(first, lowered), account, NOW)

        assert (entitlement.seats, entitlement.max_members) == (8, 8)
        assert entitlement.storage_quota_bytes == 8 * 250 * GIB

    def test_a_purchase_after_the_lower_minimum_reads_that_minimum(self) -> None:
        first = terms_version(BillingPlan.TEAM, 1, min_seats=8, max_seats=50)
        lowered = terms_version(BillingPlan.TEAM, 2, min_seats=6, max_seats=50)
        account = _account(
            plan=BillingPlan.TEAM, status=BillingStatus.ACTIVE, seats=6, terms_id=lowered.id
        )
        book = _book(first, lowered)

        assert resolve_entitlement(book, account, NOW).max_members == 6
        # The pinned organization may still buy down to the lowest minimum.
        pinned = _account(
            plan=BillingPlan.TEAM, status=BillingStatus.ACTIVE, seats=8, terms_id=first.id
        )
        assert account_seat_range(book, pinned, BillingPlan.TEAM, NOW) == SeatRange(6, 50)

    def test_a_raised_minimum_reaches_every_organization_below_it(self) -> None:
        first = terms_version(BillingPlan.TEAM, 1)
        raised = terms_version(BillingPlan.TEAM, 2, min_seats=7)
        account = _account(
            plan=BillingPlan.TEAM, status=BillingStatus.ACTIVE, seats=5, terms_id=first.id
        )

        assert resolve_entitlement(_book(first, raised), account, NOW).max_members == 7


class TestFreeFloor:
    def test_a_short_special_range_never_leaves_a_paying_organization_below_free(self) -> None:
        account = _account(
            plan=BillingPlan.TEAM,
            status=BillingStatus.ACTIVE,
            seats=1,
            special_min_seats=1,
            special_max_seats=200,
        )

        entitlement = resolve_entitlement(SHIPPED, account, NOW)

        assert entitlement.plan is BillingPlan.TEAM
        assert entitlement.max_members == 5
        assert entitlement.storage_quota_bytes == 250 * GIB

    def test_a_comp_below_free_is_lifted_and_extras_still_add(self) -> None:
        account = _account(
            comp_plan=BillingPlan.BUSINESS,
            comp_seats=2,
            special_min_seats=2,
            special_max_seats=20,
            special_extra_members=3,
        )

        entitlement = resolve_entitlement(SHIPPED, account, NOW)

        assert entitlement.source is EntitlementSource.COMP
        assert entitlement.max_members == 5 + 3

    def test_the_floor_follows_a_free_raise(self) -> None:
        raised = terms_version(BillingPlan.FREE, 2, member_cap=7, storage_gib=20)
        team = terms_version(BillingPlan.TEAM, 1)
        account = _account(
            plan=BillingPlan.TEAM,
            status=BillingStatus.ACTIVE,
            seats=2,
            terms_id=team.id,
            special_min_seats=2,
            special_max_seats=20,
        )

        entitlement = resolve_entitlement(_book(raised, team), account, NOW)

        assert entitlement.max_members == 7
        assert entitlement.storage_quota_bytes == 2 * 250 * GIB


class TestSpecialTerms:
    def test_extras_add_to_free(self) -> None:
        account = _account(special_extra_members=20, special_extra_storage_gib=500)

        entitlement = resolve_entitlement(SHIPPED, account, NOW)

        assert entitlement.source is EntitlementSource.FREE
        assert entitlement.max_members == 25
        assert entitlement.storage_quota_bytes == 510 * GIB

    def test_extras_add_to_the_combined_paid_and_comp_caps(self) -> None:
        account = _account(
            plan=BillingPlan.TEAM,
            status=BillingStatus.ACTIVE,
            seats=10,
            comp_plan=BillingPlan.TEAM,
            comp_seats=12,
            special_extra_members=3,
        )

        entitlement = resolve_entitlement(SHIPPED, account, NOW)

        assert entitlement.max_members == 15
        assert entitlement.storage_quota_bytes == 12 * 250 * GIB

    def test_ended_extras_count_for_nothing(self) -> None:
        account = _account(special_extra_members=20, special_until=NOW - timedelta(seconds=1))

        assert resolve_entitlement(SHIPPED, account, NOW).max_members == 5

    def test_a_special_seat_range_replaces_every_paid_range(self) -> None:
        account = _account(
            plan=BillingPlan.TEAM,
            status=BillingStatus.ACTIVE,
            seats=2,
            special_min_seats=2,
            special_max_seats=200,
            special_until=NOW + timedelta(days=1),
        )

        assert account_seat_range(SHIPPED, account, BillingPlan.TEAM, NOW) == SeatRange(2, 200)
        assert account_seat_range(SHIPPED, account, BillingPlan.BUSINESS, NOW) == SeatRange(2, 200)
        # Two seats bill two members, which the Free floor lifts to five.
        assert resolve_entitlement(SHIPPED, account, NOW).max_members == 5

    def test_a_raised_special_minimum_raises_the_billable_floor(self) -> None:
        account = _account(
            plan=BillingPlan.TEAM,
            status=BillingStatus.ACTIVE,
            seats=5,
            special_min_seats=8,
            special_max_seats=50,
        )

        assert resolve_entitlement(SHIPPED, account, NOW).max_members == 8


class TestCapWrites:
    async def test_a_new_organization_gets_no_row_or_caps_while_billing_is_off(
        self, cap_writers: tuple[AsyncMock, AsyncMock]
    ) -> None:
        with patch(f"{_MODULE}.stage_billing_account", new=AsyncMock()) as row:
            await stage_new_organization_caps(MagicMock(), MagicMock(id=generate_id()))

        row.assert_not_awaited()
        for writer in cap_writers:
            writer.assert_not_awaited()

    async def test_a_new_organization_gets_its_row_and_free_caps_when_enabled(
        self, enable_billing: Callable[..., None], cap_writers: tuple[AsyncMock, AsyncMock]
    ) -> None:
        enable_billing()
        org_caps, storage_cap = cap_writers
        session = MagicMock()
        org_id = generate_id()
        account = BillingAccount(organization_id=org_id)

        with patch(f"{_MODULE}.stage_billing_account", new=AsyncMock(return_value=account)):
            await stage_new_organization_caps(session, MagicMock(id=org_id))

        org_caps.assert_awaited_once_with(session, org_id, plan="free", max_members=5)
        storage_cap.assert_awaited_once_with(session, org_id, 10 * GIB, previous_cap_bytes=None)
        assert (account.applied_max_members, account.applied_storage_quota_bytes) == (
            5,
            10 * GIB,
        )

    async def test_the_cap_billing_applied_last_is_the_previous_cap(
        self, enable_billing: Callable[..., None], cap_writers: tuple[AsyncMock, AsyncMock]
    ) -> None:
        enable_billing()
        _, storage_cap = cap_writers
        session = MagicMock()
        account = _account(applied_max_members=10, applied_storage_quota_bytes=10 * 250 * GIB)
        team_11 = entitlement_for(SHIPPED, BillingPlan.TEAM, 11, EntitlementSource.SUBSCRIPTION)

        await stage_billing_caps(session, account, team_11)

        storage_cap.assert_awaited_once_with(
            session, account.organization_id, 11 * 250 * GIB, previous_cap_bytes=10 * 250 * GIB
        )
        assert (account.applied_max_members, account.applied_storage_quota_bytes) == (
            11,
            11 * 250 * GIB,
        )

    async def test_staging_caps_refuses_while_billing_is_off(
        self, cap_writers: tuple[AsyncMock, AsyncMock]
    ) -> None:
        account = _account()
        with pytest.raises(BillingDisabledError):
            await stage_billing_caps(MagicMock(), account, resolve_entitlement(SHIPPED, None, NOW))

        for writer in cap_writers:
            writer.assert_not_awaited()
        assert account.applied_max_members is None


class TestCapsInLine:
    async def test_unknown_applied_caps_are_never_in_line(self) -> None:
        session = MagicMock()
        session.execute = AsyncMock()
        entitlement = resolve_entitlement(SHIPPED, None, NOW)

        assert not await caps_in_line(session, _account(), entitlement)

        session.execute.assert_not_awaited()

    async def test_applied_caps_from_older_terms_are_not_in_line(self) -> None:
        session = MagicMock()
        session.execute = AsyncMock()
        account = _account(applied_max_members=5, applied_storage_quota_bytes=10 * GIB)
        raised = resolve_entitlement(
            _book(terms_version(BillingPlan.FREE, 2, storage_gib=20)), account, NOW
        )

        assert not await caps_in_line(session, account, raised)

    async def test_applied_caps_matching_the_organization_are_in_line(self) -> None:
        row = MagicMock(plan="free", max_members=5, org_quota_bytes=2 * GIB, enforce=True)
        result = MagicMock()
        result.one_or_none.return_value = row
        session = MagicMock()
        session.execute = AsyncMock(return_value=result)
        account = _account(applied_max_members=5, applied_storage_quota_bytes=10 * GIB)

        assert await caps_in_line(session, account, resolve_entitlement(SHIPPED, None, NOW))


class TestFreeSlotRelease:
    @pytest.mark.parametrize(
        "source",
        [
            EntitlementSource.COMP,
            EntitlementSource.SUBSCRIPTION,
            EntitlementSource.COMP_AND_SUBSCRIPTION,
        ],
    )
    async def test_a_paid_or_comp_plan_marks_the_creation_upgraded(
        self,
        enable_billing: Callable[..., None],
        cap_writers: tuple[AsyncMock, AsyncMock],
        upgrade_marker: AsyncMock,
        source: EntitlementSource,
    ) -> None:
        enable_billing()
        session = MagicMock()
        account = _account()

        await stage_billing_caps(
            session, account, entitlement_for(SHIPPED, BillingPlan.TEAM, 5, source)
        )

        upgrade_marker.assert_awaited_once_with(session, account.organization_id)

    async def test_free_caps_leave_the_slot_counted(
        self,
        enable_billing: Callable[..., None],
        cap_writers: tuple[AsyncMock, AsyncMock],
        upgrade_marker: AsyncMock,
    ) -> None:
        enable_billing()

        await stage_billing_caps(MagicMock(), _account(), resolve_entitlement(SHIPPED, None, NOW))

        upgrade_marker.assert_not_awaited()


class TestStorageQuotaClamp:
    @pytest.mark.parametrize(
        ("org_quota_bytes", "enforce"), [(None, True), (500 * GIB, True), (1 * GIB, False)]
    )
    def test_without_a_plan_cap_the_admin_sets_any_quota(
        self, org_quota_bytes: int | None, enforce: bool
    ) -> None:
        require_storage_quota_within_plan(None, org_quota_bytes=org_quota_bytes, enforce=enforce)

    @pytest.mark.parametrize("org_quota_bytes", [5 * GIB, 10 * GIB])
    def test_lowering_to_or_below_the_plan_cap_is_allowed(self, org_quota_bytes: int) -> None:
        require_storage_quota_within_plan(10 * GIB, org_quota_bytes=org_quota_bytes, enforce=True)

    @pytest.mark.parametrize(
        ("org_quota_bytes", "enforce"),
        [(10 * GIB + 1, True), (None, True), (5 * GIB, False)],
    )
    def test_raising_clearing_or_unenforcing_is_refused(
        self, org_quota_bytes: int | None, enforce: bool
    ) -> None:
        with pytest.raises(BillingStorageQuotaLockedError):
            require_storage_quota_within_plan(
                10 * GIB, org_quota_bytes=org_quota_bytes, enforce=enforce
            )


class TestLockPlanStorageCap:
    async def test_without_billing_nothing_is_read_or_locked(self) -> None:
        session = MagicMock()
        session.scalar = AsyncMock()

        assert await lock_plan_storage_cap(session, generate_id()) is None

        session.scalar.assert_not_awaited()

    @pytest.mark.parametrize(
        ("account", "cap"),
        [
            (None, 10 * GIB),
            (_account(plan=BillingPlan.TEAM, status=BillingStatus.ACTIVE, seats=6), 1500 * GIB),
            (_account(special_extra_storage_gib=40), 50 * GIB),
        ],
        ids=["free", "team", "free_with_extras"],
    )
    async def test_the_billing_row_is_share_locked_for_the_cap(
        self, enable_billing: Callable[..., None], account: BillingAccount | None, cap: int
    ) -> None:
        enable_billing()
        session = MagicMock()
        session.scalar = AsyncMock(return_value=account)

        assert await lock_plan_storage_cap(session, generate_id()) == cap

        statement = session.scalar.await_args.args[0]
        assert statement._for_update_arg is not None
        assert statement._for_update_arg.read is True


class TestPlanStorageQuota:
    async def test_without_billing_the_plan_sets_no_ceiling(self) -> None:
        assert await plan_storage_quota_bytes(MagicMock(), generate_id()) is None

    async def test_an_organization_without_an_account_gets_the_free_cap(
        self, enable_billing: Callable[..., None]
    ) -> None:
        enable_billing()
        with patch(f"{_MODULE}.get_billing_account", new=AsyncMock(return_value=None)):
            assert await plan_storage_quota_bytes(MagicMock(), generate_id()) == 10 * GIB

    async def test_paid_seats_pool_their_storage(
        self, enable_billing: Callable[..., None], stored_terms: list[TermsVersion]
    ) -> None:
        enable_billing()
        stored_terms.append(terms_version(BillingPlan.TEAM, 2, storage_gib=300))
        account = _account(plan=BillingPlan.TEAM, status=BillingStatus.ACTIVE, seats=6)
        with patch(f"{_MODULE}.get_billing_account", new=AsyncMock(return_value=account)):
            assert await plan_storage_quota_bytes(MagicMock(), generate_id()) == 6 * 300 * GIB
