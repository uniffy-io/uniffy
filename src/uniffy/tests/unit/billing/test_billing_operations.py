"""Billing actions refuse early, validate before Stripe work, and gate on the org role."""

from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from uniffy.core.errors import MembershipRequiredError, RateLimitExceededError, ValidationError
from uniffy.core.models.billing import BillingAccount, BillingPlan, BillingStatus
from uniffy.core.models.login.organization_member import OrganizationRole
from uniffy.core.types import generate_id
from uniffy.domains.billing.budgets import CHECKOUT_BUDGET, STRIPE_BUDGET
from uniffy.domains.billing.calls import PaymentHold
from uniffy.domains.billing.config import CheckoutReturn
from uniffy.domains.billing.errors import (
    BillingCheckoutPendingError,
    BillingDisabledError,
    BillingNoSubscriptionError,
    BillingPlanNotSelfServeError,
    BillingPriceUnavailableError,
    BillingSeatsBelowInvitationsError,
    BillingSeatsBelowMembersError,
    BillingSeatsOutOfRangeError,
    BillingSubscriptionExistsError,
)
from uniffy.domains.billing.jobs.contracts import (
    CREATE_CHECKOUT,
    LIST_INVOICES,
    UPDATE_SUBSCRIPTION,
    SubscriptionAction,
)
from uniffy.domains.billing.operations import BillingOperations
from uniffy.domains.billing.overview import BillingUsage
from uniffy.domains.billing.pending import PaymentIssue, PendingChange
from uniffy.domains.billing.terms import build_terms_book
from uniffy.domains.organizations.operations import OrganizationOperations

_MODULE = "uniffy.domains.billing.operations"
_SEATS = "uniffy.domains.billing.seats"
_BUDGETS = "uniffy.domains.billing.budgets"
USER_ID = generate_id()
ORG_ID = generate_id()
CHECKOUT_URL = "https://checkout.stripe.com/c/pay/cs_test_abc"


def _subscribed(**fields: object) -> BillingAccount:
    values: dict[str, object] = {
        "organization_id": ORG_ID,
        "stripe_customer_id": "cus_test",
        "stripe_subscription_id": "sub_test",
        "plan": BillingPlan.TEAM,
        "status": BillingStatus.ACTIVE,
        "seats": 5,
        "current_period_end": datetime.now(UTC) + timedelta(days=20),
    }
    values.update(fields)
    return BillingAccount(**values)


class Harness(SimpleNamespace):
    session: MagicMock
    get_billing_account: AsyncMock
    active_members: AsyncMock
    pending: AsyncMock
    prices: AsyncMock
    call: AsyncMock
    owner: AsyncMock
    admin: AsyncMock
    rate_limit: AsyncMock

    def operations(self) -> BillingOperations:
        return BillingOperations(self.session)


@pytest.fixture
def harness(enable_billing: Callable[..., None]) -> Iterator[Harness]:
    enable_billing()
    session = MagicMock()
    session.commit = AsyncMock()
    session.execute = AsyncMock()
    # The organization's member cap; None reads as uncapped.
    session.scalar = AsyncMock(return_value=None)
    with (
        patch(f"{_MODULE}.get_billing_account", AsyncMock(return_value=None)) as get_billing_account,
        patch(f"{_SEATS}.count_active_members", AsyncMock(return_value=2)) as active_members,
        patch(f"{_SEATS}.count_pending_invitations", AsyncMock(return_value=0)) as pending,
        patch(
            f"{_MODULE}.load_organization_prices",
            AsyncMock(return_value={BillingPlan.TEAM: object(), BillingPlan.BUSINESS: object()}),
        ) as prices,
        patch(f"{_MODULE}.call_billing_job", AsyncMock()) as call,
        patch(f"{_BUDGETS}.check_rate_limit", AsyncMock()) as rate_limit,
        patch.object(
            OrganizationOperations,
            "require_org_owner",
            AsyncMock(return_value=MagicMock(role=OrganizationRole.OWNER)),
        ) as owner,
        patch.object(
            OrganizationOperations,
            "require_org_admin",
            AsyncMock(return_value=MagicMock(role=OrganizationRole.ADMIN)),
        ) as admin,
    ):
        yield Harness(
            session=session,
            get_billing_account=get_billing_account,
            active_members=active_members,
            pending=pending,
            prices=prices,
            call=call,
            owner=owner,
            admin=admin,
            rate_limit=rate_limit,
        )


class TestDisabled:
    @pytest.mark.parametrize(
        "action",
        [
            lambda ops: ops.get_billing(USER_ID, ORG_ID),
            lambda ops: ops.start_checkout(USER_ID, ORG_ID, BillingPlan.TEAM, 6),
            lambda ops: ops.confirm_checkout(USER_ID, ORG_ID, "cs_test_abcdefgh"),
            lambda ops: ops.preview_change(USER_ID, ORG_ID, None, 6),
            lambda ops: ops.update_subscription(USER_ID, ORG_ID, None, 6),
            lambda ops: ops.discard_pending_change(USER_ID, ORG_ID),
            lambda ops: ops.cancel_subscription(USER_ID, ORG_ID),
            lambda ops: ops.resume_subscription(USER_ID, ORG_ID),
            lambda ops: ops.create_portal_session(USER_ID, ORG_ID),
            lambda ops: ops.list_invoices(USER_ID, ORG_ID, 0),
        ],
    )
    async def test_every_action_refuses_before_touching_the_database(self, action) -> None:
        session = MagicMock()
        session.execute = AsyncMock()
        session.scalar = AsyncMock()
        session.commit = AsyncMock()

        with pytest.raises(BillingDisabledError):
            await action(BillingOperations(session))

        session.execute.assert_not_awaited()
        session.scalar.assert_not_awaited()
        session.commit.assert_not_awaited()


class TestGates:
    async def test_admins_read_and_only_the_owner_may_manage(self, harness: Harness) -> None:
        usage = BillingUsage(2, 0, 10, 0, None)
        with (
            patch(f"{_MODULE}.load_plan_offers", AsyncMock(return_value=())),
            patch(f"{_MODULE}.load_usage", AsyncMock(return_value=usage)),
        ):
            overview = await harness.operations().get_billing(USER_ID, ORG_ID)

        harness.admin.assert_awaited_once_with(USER_ID, ORG_ID)
        harness.owner.assert_not_awaited()
        assert overview.can_manage is False
        assert overview.account.entitlement.plan is BillingPlan.FREE

    async def test_mutations_require_the_owner(self, harness: Harness) -> None:
        harness.owner.side_effect = MembershipRequiredError("Requires organization owner")

        with pytest.raises(MembershipRequiredError):
            await harness.operations().start_checkout(USER_ID, ORG_ID, BillingPlan.TEAM, 6)

        harness.call.assert_not_awaited()

    async def test_invoices_are_readable_by_admins(self, harness: Harness) -> None:
        harness.get_billing_account.return_value = _subscribed()
        harness.call.return_value = {"invoices": []}

        assert await harness.operations().list_invoices(USER_ID, ORG_ID, 500) == []

        harness.admin.assert_awaited_once_with(USER_ID, ORG_ID)
        ref, args = harness.call.await_args.args
        assert ref is LIST_INVOICES
        assert args == {"organization_id": str(ORG_ID), "limit": 100}


class TestStartCheckout:
    async def test_queues_the_checkout_after_releasing_the_read(self, harness: Harness) -> None:
        harness.call.return_value = {"url": CHECKOUT_URL}

        url = await harness.operations().start_checkout(USER_ID, ORG_ID, BillingPlan.TEAM, 6)

        assert url == CHECKOUT_URL
        harness.session.commit.assert_awaited_once()
        ref, args = harness.call.await_args.args
        assert ref is CREATE_CHECKOUT
        assert args == {
            "organization_id": str(ORG_ID),
            "actor_user_id": str(USER_ID),
            "plan": "TEAM",
            "seats": 6,
            "return_to": "billing",
        }

    async def test_an_onboarding_checkout_asks_the_job_to_return_there(
        self, harness: Harness
    ) -> None:
        harness.call.return_value = {"url": CHECKOUT_URL}

        await harness.operations().start_checkout(
            USER_ID, ORG_ID, BillingPlan.TEAM, 6, CheckoutReturn.ONBOARDING
        )

        _ref, args = harness.call.await_args.args
        assert args["return_to"] == "onboarding"

    @pytest.mark.parametrize(
        ("plan", "seats", "error"),
        [
            (None, 6, ValidationError),
            (BillingPlan.FREE, 6, BillingPlanNotSelfServeError),
            (BillingPlan.TEAM, 0, BillingSeatsOutOfRangeError),
            (BillingPlan.TEAM, 4, BillingSeatsOutOfRangeError),
            (BillingPlan.BUSINESS, 4, BillingSeatsOutOfRangeError),
            (BillingPlan.TEAM, 51, BillingSeatsOutOfRangeError),
        ],
    )
    async def test_refuses_a_plan_or_seat_count_it_cannot_sell(
        self, harness: Harness, plan: BillingPlan | None, seats: int, error: type[Exception]
    ) -> None:
        with pytest.raises(error):
            await harness.operations().start_checkout(USER_ID, ORG_ID, plan, seats)

        harness.call.assert_not_awaited()

    async def test_refuses_seats_below_the_active_members(self, harness: Harness) -> None:
        harness.active_members.return_value = 7

        with pytest.raises(BillingSeatsBelowMembersError):
            await harness.operations().start_checkout(USER_ID, ORG_ID, BillingPlan.TEAM, 6)

        harness.call.assert_not_awaited()

    @pytest.mark.parametrize(
        "status", [BillingStatus.ACTIVE, BillingStatus.PAST_DUE, BillingStatus.UNPAID]
    )
    async def test_a_live_subscription_is_changed_instead(
        self, harness: Harness, status: BillingStatus
    ) -> None:
        harness.get_billing_account.return_value = _subscribed(status=status)

        with pytest.raises(BillingSubscriptionExistsError):
            await harness.operations().start_checkout(USER_ID, ORG_ID, BillingPlan.TEAM, 6)

        harness.call.assert_not_awaited()

    async def test_an_ended_subscription_may_check_out_again(self, harness: Harness) -> None:
        harness.get_billing_account.return_value = _subscribed(status=BillingStatus.CANCELED)
        harness.call.return_value = {"url": CHECKOUT_URL}

        assert await harness.operations().start_checkout(USER_ID, ORG_ID, BillingPlan.TEAM, 6)

    async def test_refuses_while_the_organization_has_no_price_for_the_plan(
        self, harness: Harness
    ) -> None:
        harness.prices.return_value = {}

        with pytest.raises(BillingPriceUnavailableError):
            await harness.operations().start_checkout(USER_ID, ORG_ID, BillingPlan.TEAM, 6)

        assert harness.prices.await_args.args[1] == ORG_ID
        harness.call.assert_not_awaited()

    async def test_a_job_refusal_reaches_the_caller_typed(self, harness: Harness) -> None:
        harness.call.side_effect = BillingCheckoutPendingError()

        with pytest.raises(BillingCheckoutPendingError):
            await harness.operations().start_checkout(USER_ID, ORG_ID, BillingPlan.TEAM, 6)


class TestConfirmCheckout:
    async def test_refuses_a_value_that_is_not_a_session_id(self, harness: Harness) -> None:
        with pytest.raises(ValidationError):
            await harness.operations().confirm_checkout(USER_ID, ORG_ID, "sub_123; drop")

        harness.call.assert_not_awaited()

    async def test_returns_the_account_the_job_left(self, harness: Harness) -> None:
        harness.call.return_value = {"applied": True}
        harness.get_billing_account.return_value = _subscribed()

        applied, account = await harness.operations().confirm_checkout(
            USER_ID, ORG_ID, "cs_test_a1B2c3D4e5"
        )

        assert applied is True
        assert account.entitlement.plan is BillingPlan.TEAM
        assert account.entitlement.seats == 5


class TestChangeSubscription:
    async def test_needs_a_subscription_holding_its_plan(self, harness: Harness) -> None:
        harness.get_billing_account.return_value = _subscribed(status=BillingStatus.UNPAID)

        with pytest.raises(BillingNoSubscriptionError):
            await harness.operations().update_subscription(USER_ID, ORG_ID, None, 6)

    async def test_a_plan_change_keeps_the_seats(self, harness: Harness) -> None:
        harness.get_billing_account.return_value = _subscribed(seats=7)
        harness.call.return_value = {"applied": True}

        await harness.operations().update_subscription(USER_ID, ORG_ID, BillingPlan.BUSINESS, None)

        ref, args = harness.call.await_args.args
        assert ref is UPDATE_SUBSCRIPTION
        assert args["action"] == SubscriptionAction.CHANGE.value
        assert (args["plan"], args["seats"]) == ("BUSINESS", 7)

    async def test_a_plan_change_reads_the_terms_once_for_seats_and_price(
        self, harness: Harness
    ) -> None:
        harness.get_billing_account.return_value = _subscribed(seats=7)
        harness.call.return_value = {"increase": True}
        book = build_terms_book(())
        with (
            patch(f"{_MODULE}.load_account_terms", AsyncMock(return_value=book)) as load,
            patch(f"{_MODULE}.read_preview", MagicMock()),
        ):
            await harness.operations().preview_change(USER_ID, ORG_ID, BillingPlan.BUSINESS, None)

        load.assert_awaited_once()
        assert harness.prices.await_args.args[2] is book

    async def test_a_seat_change_keeps_its_price_so_needs_none_listed(
        self, harness: Harness
    ) -> None:
        harness.get_billing_account.return_value = _subscribed(seats=5)
        harness.prices.return_value = {}
        harness.call.return_value = {"applied": True}

        await harness.operations().update_subscription(USER_ID, ORG_ID, None, 7)

        harness.prices.assert_not_awaited()
        assert harness.call.await_args.args[1]["seats"] == 7

    async def test_seats_below_the_active_members_refuse(self, harness: Harness) -> None:
        harness.get_billing_account.return_value = _subscribed()
        harness.active_members.return_value = 6

        with pytest.raises(BillingSeatsBelowMembersError):
            await harness.operations().preview_change(USER_ID, ORG_ID, None, 5)

        harness.call.assert_not_awaited()

    @pytest.mark.parametrize("action", ["preview_change", "update_subscription"])
    async def test_a_decrease_that_strands_open_invitations_refuses(
        self, harness: Harness, action: str
    ) -> None:
        harness.get_billing_account.return_value = _subscribed(seats=7)
        harness.session.scalar.return_value = 7
        harness.active_members.return_value = 5
        harness.pending.return_value = 2

        with pytest.raises(BillingSeatsBelowInvitationsError):
            await getattr(harness.operations(), action)(USER_ID, ORG_ID, None, 6)

        harness.call.assert_not_awaited()

    async def test_no_change_makes_no_provider_call(self, harness: Harness) -> None:
        harness.get_billing_account.return_value = _subscribed(seats=5)

        await harness.operations().update_subscription(USER_ID, ORG_ID, BillingPlan.TEAM, 5)

        harness.call.assert_not_awaited()

    async def test_cancel_twice_calls_the_provider_once(self, harness: Harness) -> None:
        harness.get_billing_account.return_value = _subscribed(cancel_at_period_end=True)

        state = await harness.operations().cancel_subscription(USER_ID, ORG_ID)

        assert state.cancel_at_period_end is True
        harness.call.assert_not_awaited()

    async def test_an_applied_change_carries_no_payment_hold(self, harness: Harness) -> None:
        harness.get_billing_account.return_value = _subscribed(seats=5)
        harness.call.return_value = {"applied": True}

        _, hold = await harness.operations().update_subscription(USER_ID, ORG_ID, None, 6)

        assert hold is None

    async def test_a_waiting_change_returns_where_and_why_it_waits(self, harness: Harness) -> None:
        expires_at = datetime.now(UTC) + timedelta(hours=23)
        waiting = _subscribed(
            seats=5,
            pending_change_plan=BillingPlan.TEAM,
            pending_change_seats=6,
            pending_change_expires_at=expires_at,
            pending_change_invoice_id="in_wait",
        )
        harness.get_billing_account.side_effect = [_subscribed(seats=5), waiting]
        harness.call.return_value = {
            "applied": False,
            "payment_pending": True,
            "payment_url": "https://invoice.stripe.com/i/acct_1/test_1",
            "payment_issue": "authentication_required",
        }

        account, hold = await harness.operations().update_subscription(USER_ID, ORG_ID, None, 6)

        assert hold == PaymentHold(
            issue=PaymentIssue.AUTHENTICATION_REQUIRED,
            url="https://invoice.stripe.com/i/acct_1/test_1",
        )
        assert account.pending == PendingChange(
            plan=BillingPlan.TEAM, seats=6, expires_at=expires_at, invoice_id="in_wait"
        )
        # The caps follow the items Stripe kept, so the entitlement still has 5 seats.
        assert (account.seats, account.entitlement.seats) == (5, 5)

    async def test_keeping_the_plan_asks_the_job_to_discard(self, harness: Harness) -> None:
        waiting = _subscribed(
            pending_change_plan=BillingPlan.TEAM,
            pending_change_seats=6,
            pending_change_expires_at=datetime.now(UTC) + timedelta(hours=2),
            pending_change_invoice_id="in_wait",
        )
        harness.get_billing_account.side_effect = [waiting, _subscribed()]
        harness.call.return_value = {"applied": True}

        discarded, account = await harness.operations().discard_pending_change(USER_ID, ORG_ID)

        assert discarded is True
        assert account.pending is None
        ref, args = harness.call.await_args.args
        assert ref is UPDATE_SUBSCRIPTION
        assert args["action"] == SubscriptionAction.DISCARD_PENDING.value
        assert (args["plan"], args["seats"]) == (None, None)
        harness.owner.assert_awaited_once()

    @pytest.mark.parametrize(
        "pending",
        [
            {},
            {
                "pending_change_plan": BillingPlan.TEAM,
                "pending_change_seats": 6,
                "pending_change_expires_at": datetime.now(UTC) - timedelta(minutes=1),
                "pending_change_invoice_id": "in_wait",
            },
        ],
        ids=["none_waits", "expired"],
    )
    async def test_with_no_live_change_keeping_the_plan_calls_nobody(
        self, harness: Harness, pending: dict[str, object]
    ) -> None:
        harness.get_billing_account.return_value = _subscribed(**pending)

        discarded, account = await harness.operations().discard_pending_change(USER_ID, ORG_ID)

        assert (discarded, account.pending) == (False, None)
        harness.call.assert_not_awaited()
        harness.rate_limit.assert_not_awaited()

    async def test_resume_asks_the_job_with_no_plan_or_seats(self, harness: Harness) -> None:
        harness.get_billing_account.return_value = _subscribed(cancel_at_period_end=True)
        harness.call.return_value = {"applied": True}

        await harness.operations().resume_subscription(USER_ID, ORG_ID)

        _, args = harness.call.await_args.args
        assert args["action"] == SubscriptionAction.RESUME.value
        assert args["plan"] is None
        assert args["seats"] is None


class TestPortalAndInvoices:
    async def test_portal_needs_a_customer(self, harness: Harness) -> None:
        with pytest.raises(BillingNoSubscriptionError):
            await harness.operations().create_portal_session(USER_ID, ORG_ID)

        harness.call.assert_not_awaited()

    async def test_no_customer_lists_no_invoices_without_a_call(self, harness: Harness) -> None:
        assert await harness.operations().list_invoices(USER_ID, ORG_ID, 0) == []

        harness.call.assert_not_awaited()


def _invoice_row() -> dict[str, object]:
    return {
        "id": "in_1",
        "number": "UNI-0001",
        "status": "paid",
        "amount_due": 1400,
        "currency": "eur",
        "created": 1_800_000_000,
        "hosted_invoice_url": "https://invoice.stripe.com/i/acct_1/in_1",
        "invoice_pdf": "https://pay.stripe.com/invoice/acct_1/in_1/pdf",
    }


class TestInvoiceLinks:
    async def test_admins_see_the_rows_without_the_billing_details_links(
        self, harness: Harness
    ) -> None:
        harness.get_billing_account.return_value = _subscribed()
        harness.call.return_value = {"invoices": [_invoice_row()]}

        [invoice] = await harness.operations().list_invoices(USER_ID, ORG_ID, 0)

        assert (invoice.number, invoice.amount_due) == ("UNI-0001", 1400)
        assert invoice.hosted_invoice_url is None
        assert invoice.invoice_pdf_url is None

    async def test_the_owner_gets_the_links(self, harness: Harness) -> None:
        harness.admin.return_value = MagicMock(role=OrganizationRole.OWNER)
        harness.get_billing_account.return_value = _subscribed()
        harness.call.return_value = {"invoices": [_invoice_row()]}

        [invoice] = await harness.operations().list_invoices(USER_ID, ORG_ID, 0)

        assert invoice.hosted_invoice_url == "https://invoice.stripe.com/i/acct_1/in_1"
        assert invoice.invoice_pdf_url == "https://pay.stripe.com/invoice/acct_1/in_1/pdf"


class TestRateLimits:
    def _buckets(self, harness: Harness) -> list[tuple[str, int]]:
        return [(c.kwargs["key"], c.kwargs["limit"]) for c in harness.rate_limit.await_args_list]

    @pytest.mark.parametrize(
        "action",
        [
            lambda ops: ops.start_checkout(USER_ID, ORG_ID, BillingPlan.TEAM, 6),
            lambda ops: ops.confirm_checkout(USER_ID, ORG_ID, "cs_test_a1B2c3D4e5"),
        ],
        ids=["start", "confirm"],
    )
    async def test_checkout_spends_the_tight_per_user_and_per_org_budget(
        self, harness: Harness, action
    ) -> None:
        harness.call.return_value = {"url": CHECKOUT_URL, "applied": True}

        await action(harness.operations())

        assert self._buckets(harness) == [
            (f"rl:billing:checkout:user:{USER_ID}", CHECKOUT_BUDGET.per_user),
            (f"rl:billing:checkout:org:{ORG_ID}", CHECKOUT_BUDGET.per_organization),
        ]
        assert CHECKOUT_BUDGET.per_user < STRIPE_BUDGET.per_user

    @pytest.mark.parametrize(
        "action",
        [
            lambda ops: ops.preview_change(USER_ID, ORG_ID, None, 6),
            lambda ops: ops.update_subscription(USER_ID, ORG_ID, None, 6),
            lambda ops: ops.cancel_subscription(USER_ID, ORG_ID),
            lambda ops: ops.create_portal_session(USER_ID, ORG_ID),
            lambda ops: ops.list_invoices(USER_ID, ORG_ID, 0),
        ],
        ids=["preview", "update", "cancel", "portal", "invoices"],
    )
    async def test_every_other_stripe_call_spends_the_shared_budget(
        self, harness: Harness, action
    ) -> None:
        harness.get_billing_account.return_value = _subscribed()
        harness.call.return_value = {"url": CHECKOUT_URL, "applied": True, "invoices": []}

        with patch(f"{_MODULE}.read_preview", MagicMock()):
            await action(harness.operations())

        assert self._buckets(harness) == [
            (f"rl:billing:stripe:user:{USER_ID}", STRIPE_BUDGET.per_user),
            (f"rl:billing:stripe:org:{ORG_ID}", STRIPE_BUDGET.per_organization),
        ]

    async def test_a_spent_budget_refuses_before_stripe_is_called(self, harness: Harness) -> None:
        harness.rate_limit.side_effect = RateLimitExceededError(
            resource="billing checkout (per user)", limit=10, window_seconds=600
        )

        with pytest.raises(RateLimitExceededError):
            await harness.operations().start_checkout(USER_ID, ORG_ID, BillingPlan.TEAM, 6)

        harness.call.assert_not_awaited()

    async def test_a_request_that_needs_no_stripe_call_spends_nothing(
        self, harness: Harness
    ) -> None:
        harness.get_billing_account.return_value = _subscribed(seats=5)
        await harness.operations().update_subscription(USER_ID, ORG_ID, BillingPlan.TEAM, 5)
        harness.get_billing_account.return_value = None
        assert await harness.operations().list_invoices(USER_ID, ORG_ID, 0) == []

        harness.rate_limit.assert_not_awaited()
