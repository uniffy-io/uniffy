"""Stripe prices per terms version and per organization, and moving a subscription to its price."""

from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import UUID

import pytest

from uniffy.core.audit.actions import Action
from uniffy.core.errors import (
    NotFoundError,
    PermissionDeniedError,
    RateLimitExceededError,
    ValidationError,
)
from uniffy.core.jobs import JobEnqueueOutcome, JobEnqueueResult
from uniffy.core.models.billing import (
    BillingAccount,
    BillingCustomPrice,
    BillingPlan,
    BillingStatus,
)
from uniffy.core.types import generate_id
from uniffy.domains.billing.budgets import OPERATOR_MOVE_ALL_BUDGET, OPERATOR_PRICE_BUDGET
from uniffy.domains.billing.catalog import BILLING_CATALOG, MAX_UNIT_AMOUNT
from uniffy.domains.billing.errors import (
    BillingActorRefusedError,
    BillingDisabledError,
    BillingNoSubscriptionError,
    BillingPriceUnavailableError,
    BillingProviderUnavailableError,
)
from uniffy.domains.billing.jobs import jobs
from uniffy.domains.billing.jobs import prices as price_jobs
from uniffy.domains.billing.jobs.contracts import (
    CLOSE_STALE_CHECKOUT,
    CREATE_TERMS_PRICE,
    MOVE_PRICE,
    price_move_job_id,
)
from uniffy.domains.billing.platform import egress
from uniffy.domains.billing.platform.operations import PlatformBillingOperations
from uniffy.domains.billing.platform.prices import PlatformPriceOperations, PriceCalls, PriceMove
from uniffy.domains.billing.prices import OrganizationPrice, organization_prices
from uniffy.domains.billing.stripe import StripeError, flatten_form, form_digest
from uniffy.domains.billing.stripe import prices as stripe_prices
from uniffy.domains.billing.sync import SyncSource
from uniffy.domains.billing.terms import TermsVersion, build_terms_book
from uniffy.tests.unit.billing.fakes import (
    PRICES,
    FakeStripe,
    billing_config,
    fake_session,
    session_opener,
    terms_version,
)

ORG_ID = generate_id()
ACTOR_ID = generate_id()
TEAM = BILLING_CATALOG.plan(BillingPlan.TEAM)
CUSTOM = OrganizationPrice(
    plan=BillingPlan.TEAM, price_id="price_custom", unit_amount=500, currency="eur", custom=True
)
PERIOD_END = int((datetime.now(UTC) + timedelta(days=20)).timestamp())


def _subscription(price_id: str = "price_old", unit_amount: int = 700) -> dict[str, Any]:
    return {
        "id": "sub_1",
        "customer": "cus_1",
        "status": "active",
        "items": {
            "data": [
                {
                    "id": "si_1",
                    "quantity": 6,
                    "current_period_end": PERIOD_END,
                    "price": {
                        "id": price_id,
                        "unit_amount": unit_amount,
                        "metadata": {"uniffy_plan": "TEAM"},
                    },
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
        "seats": 6,
        "stripe_price_id": "price_old",
    }
    values.update(fields)
    return BillingAccount(**values)


class TestStripePrices:
    async def test_a_version_price_takes_the_lookup_key_and_names_its_version(self) -> None:
        stripe = FakeStripe()

        assert await stripe_prices.create_terms_price(stripe, TEAM, 3, 800) == "price_created"

        form = stripe.create_price.await_args.args[0]
        assert flatten_form(form) == {
            "product": "uniffy_team",
            "currency": "eur",
            "unit_amount": "800",
            "recurring[interval]": "month",
            "recurring[usage_type]": "licensed",
            "lookup_key": "uniffy_team_monthly",
            "transfer_lookup_key": "true",
            "nickname": "Team monthly, terms version 3",
            "metadata[uniffy_plan]": "TEAM",
            "metadata[uniffy_terms_version]": "3",
        }
        # The same version and amount replay one price; any other version gets its own.
        assert stripe.create_price.await_args.kwargs["idempotency_key"] == (
            f"uniffy:terms-price:TEAM:3:{form_digest(form)}"
        )

    async def test_a_custom_price_has_no_lookup_key_and_names_its_organization(self) -> None:
        stripe = FakeStripe()

        await stripe_prices.create_custom_price(stripe, TEAM, ORG_ID, 500, nonce="job-7")

        form = flatten_form(stripe.create_price.await_args.args[0])
        assert "lookup_key" not in form
        assert "transfer_lookup_key" not in form
        assert form["metadata[uniffy_plan]"] == "TEAM"
        assert form["metadata[uniffy_organization_id]"] == str(ORG_ID)
        assert stripe.create_price.await_args.kwargs["idempotency_key"] == (
            f"uniffy:custom-price:{ORG_ID}:TEAM:job-7"
        )

    async def test_an_answer_without_a_price_id_is_a_stripe_fault(self) -> None:
        stripe = FakeStripe()
        stripe.create_price.return_value = {"id": "prod_wrong"}

        with pytest.raises(StripeError):
            await stripe_prices.create_terms_price(stripe, TEAM, 2, 800)


class TestPriceJobs:
    async def test_the_move_job_hands_on_what_the_operator_confirmed(
        self, enable_billing: Callable[..., None]
    ) -> None:
        enable_billing()
        terms_id = generate_id()
        with patch.object(
            price_jobs, "move_price", AsyncMock(return_value={"moved": False})
        ) as move:
            answer = await jobs.move_price(
                {}, str(ORG_ID), str(ACTOR_ID), "spring", True, "price_team", str(terms_id)
            )

        assert answer == {"moved": False}
        assert move.await_args.kwargs == {
            "apply_current_terms": True,
            "expected_price_id": "price_team",
            "expected_terms_id": terms_id,
        }

    async def test_a_move_an_older_release_queued_expects_nothing(
        self, enable_billing: Callable[..., None]
    ) -> None:
        enable_billing()
        with patch.object(price_jobs, "move_price", AsyncMock(return_value={"moved": True})) as move:
            await jobs.move_price({}, str(ORG_ID), str(ACTOR_ID), "spring")

        assert move.await_args.kwargs == {
            "apply_current_terms": False,
            "expected_price_id": None,
            "expected_terms_id": None,
        }

    async def test_the_custom_price_job_keys_on_its_own_run(
        self, enable_billing: Callable[..., None]
    ) -> None:
        enable_billing()
        stripe = FakeStripe()
        with patch.object(price_jobs, "stripe_client", MagicMock(return_value=stripe)):
            answer = await jobs.create_custom_price({"job_id": "job-9"}, str(ORG_ID), "TEAM", 500)

        assert answer == {"price_id": "price_created"}
        assert stripe.create_price.await_args.kwargs["idempotency_key"].endswith(":job-9")

    @pytest.mark.parametrize("plan", ["FREE", "ENTERPRISE"])
    async def test_a_plan_without_a_price_is_refused_before_stripe(
        self, enable_billing: Callable[..., None], plan: str
    ) -> None:
        enable_billing()
        stripe = FakeStripe()
        with patch.object(price_jobs, "stripe_client", MagicMock(return_value=stripe)):
            answer = await jobs.create_terms_price({}, plan, 2, 800)

        assert "error" in answer
        stripe.create_price.assert_not_awaited()


@dataclass
class MoveRun:
    session: MagicMock
    stripe: FakeStripe
    account: BillingAccount
    operator: AsyncMock
    lock: AsyncMock
    read: AsyncMock
    prices: AsyncMock
    apply: AsyncMock

    async def move(
        self,
        *,
        apply_current_terms: bool = False,
        expected_price_id: str | None = "price_custom",
        expected_terms_id: UUID | None = None,
    ) -> dict[str, Any]:
        return await price_jobs.move_price(
            billing_config(),
            ORG_ID,
            ACTOR_ID,
            "spring prices",
            apply_current_terms=apply_current_terms,
            expected_price_id=expected_price_id,
            expected_terms_id=expected_terms_id,
        )

    def order(self) -> MagicMock:
        """The Stripe update and the caps write, in the order they ran."""
        calls = MagicMock()
        calls.attach_mock(self.stripe.update_subscription, "update")
        calls.attach_mock(self.apply, "apply")
        return calls


@pytest.fixture
def move_run() -> Iterator[Callable[..., MoveRun]]:
    stripe = FakeStripe()
    session = fake_session()

    def build(account: BillingAccount | None = None, current: Any = None) -> MoveRun:
        held = account if account is not None else _account()
        lock.return_value = held
        read.return_value = current if current is not None else _subscription()
        return MoveRun(session, stripe, held, operator, lock, read, prices, apply)

    with (
        patch.object(price_jobs, "open_session", session_opener(session)),
        patch.object(price_jobs, "stripe_client", MagicMock(return_value=stripe)),
        patch.object(price_jobs, "require_system_admin", AsyncMock()) as operator,
        patch.object(price_jobs, "lock_billing_account", AsyncMock()) as lock,
        patch.object(price_jobs, "read_held_subscription", AsyncMock()) as read,
        patch.object(
            price_jobs,
            "load_organization_prices",
            AsyncMock(return_value={**PRICES, BillingPlan.TEAM: CUSTOM}),
        ) as prices,
        patch.object(price_jobs, "stage_subscription", AsyncMock(return_value=True)) as apply,
    ):
        yield build


class TestMovePrice:
    async def test_a_subscription_behind_moves_without_proration_and_audits_the_operator(
        self, move_run: Callable[..., MoveRun]
    ) -> None:
        run = move_run()
        updated = _subscription("price_custom", 500)
        run.stripe.update_subscription.return_value = updated

        assert await run.move() == {"moved": True}

        subscription_id, form = run.stripe.update_subscription.await_args.args
        assert subscription_id == "sub_1"
        assert form == {
            "items": [{"id": "si_1", "price": "price_custom", "quantity": 6}],
            "proration_behavior": "none",
        }
        assert run.stripe.update_subscription.await_args.kwargs["idempotency_key"] == (
            "uniffy:price-move:sub_1:price_old:price_custom"
        )
        assert run.read.await_args.kwargs["source"] is SyncSource.OPERATOR
        args, kwargs = run.apply.await_args
        assert args[2] is updated
        assert (kwargs["source"], kwargs["actor_user_id"]) == (SyncSource.OPERATOR, ACTOR_ID)
        change = kwargs["operator_change"]
        assert (change.tenant_action, change.platform_action, change.reason) == (
            Action.BILLING_PRICE_MOVED,
            Action.SYSTEM_BILLING_PRICE_MOVED,
            "spring prices",
        )
        assert kwargs["apply_current_terms"] is False
        run.session.commit.assert_awaited_once()

    async def test_the_caps_are_written_once_after_stripe_answers(
        self, move_run: Callable[..., MoveRun]
    ) -> None:
        run = move_run()
        run.stripe.update_subscription.return_value = _subscription("price_custom", 500)
        calls = run.order()

        await run.move()

        # Nothing holds the organization or quota rows while Stripe updates the subscription.
        assert [name for name, *_ in calls.mock_calls] == ["update", "apply"]

    async def test_a_move_applying_the_current_terms_says_so_when_applied(
        self, move_run: Callable[..., MoveRun]
    ) -> None:
        run = move_run()
        run.stripe.update_subscription.return_value = _subscription("price_custom", 500)

        assert await run.move(apply_current_terms=True) == {"moved": True}

        assert run.apply.await_args.kwargs["apply_current_terms"] is True

    async def test_a_subscription_on_its_price_records_stripe_state_as_no_one_s(
        self, move_run: Callable[..., MoveRun]
    ) -> None:
        current = _subscription("price_custom", 500)
        run = move_run(current=current)

        assert await run.move() == {"moved": False}

        run.stripe.update_subscription.assert_not_awaited()
        args, kwargs = run.apply.await_args
        assert args[2] is current
        assert (kwargs["operator_change"], kwargs["actor_user_id"]) == (None, None)

    async def test_the_current_terms_apply_when_the_price_is_already_current(
        self, move_run: Callable[..., MoveRun]
    ) -> None:
        current = _subscription("price_custom", 500)
        run = move_run(current=current)

        assert await run.move(apply_current_terms=True) == {"moved": False}

        run.stripe.update_subscription.assert_not_awaited()
        args, kwargs = run.apply.await_args
        assert args[2] is current
        assert kwargs["apply_current_terms"] is True
        assert kwargs["operator_change"].tenant_action == Action.BILLING_PRICE_MOVED

    async def test_a_move_confirmed_for_a_price_since_replaced_is_skipped(
        self, move_run: Callable[..., MoveRun]
    ) -> None:
        run = move_run()

        assert await run.move(expected_price_id="price_custom_before") == {"moved": False}

        run.stripe.update_subscription.assert_not_awaited()
        run.apply.assert_not_awaited()
        run.session.commit.assert_not_awaited()

    async def test_applying_terms_confirmed_before_a_newer_version_is_skipped(
        self, move_run: Callable[..., MoveRun], stored_terms: list[TermsVersion]
    ) -> None:
        confirmed = terms_version(BillingPlan.TEAM, 1)
        stored_terms.extend([confirmed, terms_version(BillingPlan.TEAM, 2, storage_gib=100)])
        run = move_run()

        answer = await run.move(apply_current_terms=True, expected_terms_id=confirmed.id)

        assert answer == {"moved": False}
        run.stripe.update_subscription.assert_not_awaited()
        run.apply.assert_not_awaited()

    async def test_the_confirmed_terms_only_matter_when_they_are_applied(
        self, move_run: Callable[..., MoveRun]
    ) -> None:
        run = move_run()
        run.stripe.update_subscription.return_value = _subscription("price_custom", 500)

        assert await run.move(expected_terms_id=generate_id()) == {"moved": True}

    async def test_a_job_an_older_release_queued_moves_without_an_expectation(
        self, move_run: Callable[..., MoveRun]
    ) -> None:
        run = move_run()
        run.stripe.update_subscription.return_value = _subscription("price_custom", 500)

        assert await run.move(expected_price_id=None) == {"moved": True}

    @pytest.mark.parametrize(
        "refusal", [PermissionDeniedError("system admin"), NotFoundError("User", "x")]
    )
    async def test_an_actor_no_longer_an_operator_is_refused_before_the_lock(
        self, move_run: Callable[..., MoveRun], refusal: Exception
    ) -> None:
        run = move_run()
        run.operator.side_effect = refusal

        with pytest.raises(BillingActorRefusedError):
            await run.move()

        run.lock.assert_not_awaited()
        run.read.assert_not_awaited()
        run.stripe.update_subscription.assert_not_awaited()

    async def test_no_live_subscription_is_refused_before_stripe(
        self, move_run: Callable[..., MoveRun]
    ) -> None:
        run = move_run(_account(status=BillingStatus.CANCELED))

        with pytest.raises(BillingNoSubscriptionError):
            await run.move()

        run.read.assert_not_awaited()

    async def test_a_subscription_stripe_ended_is_recorded_and_refused(
        self, move_run: Callable[..., MoveRun]
    ) -> None:
        ended = {**_subscription(), "status": "canceled"}
        run = move_run(current=ended)

        with pytest.raises(BillingNoSubscriptionError):
            await run.move()

        assert run.apply.await_args.args[2] is ended
        run.session.commit.assert_awaited_once()
        run.stripe.update_subscription.assert_not_awaited()

    async def test_a_subscription_stripe_lost_is_refused(
        self, move_run: Callable[..., MoveRun]
    ) -> None:
        run = move_run()
        run.read.return_value = None

        with pytest.raises(BillingNoSubscriptionError):
            await run.move()

        run.session.commit.assert_awaited_once()
        run.stripe.update_subscription.assert_not_awaited()

    async def test_a_plan_with_no_price_refuses(self, move_run: Callable[..., MoveRun]) -> None:
        run = move_run()
        run.prices.return_value = {}

        with pytest.raises(BillingPriceUnavailableError):
            await run.move()

        run.stripe.update_subscription.assert_not_awaited()


class TestOrganizationPrices:
    def test_the_custom_price_wins_and_an_unpriced_version_sells_nothing(self) -> None:
        book = build_terms_book([
            terms_version(BillingPlan.TEAM, 1, price_id="price_team_v1"),
            terms_version(BillingPlan.TEAM, 2, price_id="price_team_v2", unit_amount=800),
            terms_version(BillingPlan.BUSINESS, 1),
        ])
        custom = BillingCustomPrice(
            organization_id=ORG_ID,
            plan=BillingPlan.BUSINESS,
            unit_amount=1200,
            stripe_price_id="price_business_custom",
        )

        assert organization_prices(book, []) == {
            BillingPlan.TEAM: OrganizationPrice(
                BillingPlan.TEAM, "price_team_v2", 800, "eur", custom=False
            )
        }
        assert organization_prices(book, [custom])[BillingPlan.BUSINESS] == OrganizationPrice(
            BillingPlan.BUSINESS, "price_business_custom", 1200, "eur", custom=True
        )


@dataclass
class Ops:
    session: MagicMock
    calls: PriceCalls
    create: AsyncMock
    mover: AsyncMock
    queue: AsyncMock
    closer: AsyncMock
    held: AsyncMock
    account: AsyncMock
    prices: AsyncMock
    audit: AsyncMock
    rate_limit: AsyncMock

    def operations(self) -> PlatformPriceOperations:
        return PlatformPriceOperations(self.session, self.calls)

    async def set(self, unit_amount: int = 500, **kwargs: Any) -> Any:
        values: dict[str, Any] = {
            "actor_user_id": ACTOR_ID,
            "organization_id": ORG_ID,
            "plan": BillingPlan.TEAM,
            "unit_amount": unit_amount,
            "reason": "design partner",
        }
        values.update(kwargs)
        return await self.operations().set_custom_price(**values)

    async def clear(self) -> Any:
        return await self.operations().clear_custom_price(
            actor_user_id=ACTOR_ID, organization_id=ORG_ID, plan=BillingPlan.TEAM, reason="ended"
        )

    def budgets(self) -> list[str]:
        return [call.kwargs["key"] for call in self.rate_limit.await_args_list]


_PLATFORM = "uniffy.domains.billing.platform.prices"
_BUDGETS = "uniffy.domains.billing.budgets"


def _move(reason: str, *, price: str | None, apply: bool = False, terms: Any = None) -> PriceMove:
    return PriceMove(
        organization_id=ORG_ID,
        actor_user_id=ACTOR_ID,
        reason=reason,
        apply_current_terms=apply,
        expected_price_id=price,
        expected_terms_id=terms,
    )


def _open_checkout(**fields: Any) -> BillingAccount:
    values: dict[str, Any] = {
        "status": BillingStatus.NONE,
        "stripe_subscription_id": None,
        "pending_checkout_session_id": "cs_open",
        "pending_checkout_expires_at": datetime.now(UTC) + timedelta(minutes=30),
    }
    values.update(fields)
    return _account(**values)


@pytest.fixture
def ops(enable_billing: Callable[..., None]) -> Iterator[Ops]:
    enable_billing()
    session = fake_session()
    create = AsyncMock(return_value="price_custom")
    mover = AsyncMock(return_value=True)
    queue = AsyncMock(return_value=True)
    closer = AsyncMock()
    calls = PriceCalls(
        create_custom_price=create,
        move_price=mover,
        queue_price_move=queue,
        close_stale_checkout=closer,
    )
    with (
        patch(f"{_PLATFORM}.require_system_admin", AsyncMock()),
        patch.object(PlatformBillingOperations, "require_live_organization", AsyncMock()),
        patch.object(PlatformBillingOperations, "row", AsyncMock(return_value="row")),
        patch(f"{_PLATFORM}.stage_billing_account", AsyncMock()),
        patch(f"{_PLATFORM}.get_custom_price", AsyncMock(return_value=None)) as held,
        patch(f"{_PLATFORM}.get_billing_account", AsyncMock(return_value=None)) as account,
        patch(
            f"{_PLATFORM}.load_organization_prices",
            AsyncMock(return_value={**PRICES, BillingPlan.TEAM: CUSTOM}),
        ) as prices,
        patch(f"{_PLATFORM}.stage_billing_audit", AsyncMock()) as audit,
        patch(f"{_BUDGETS}.check_rate_limit", AsyncMock()) as rate_limit,
    ):
        yield Ops(
            session, calls, create, mover, queue, closer, held, account, prices, audit, rate_limit
        )


class TestPlatformPriceRefusals:
    @pytest.mark.parametrize(
        "action",
        [
            lambda ops: ops.set_custom_price(
                actor_user_id=ACTOR_ID,
                organization_id=ORG_ID,
                plan=BillingPlan.TEAM,
                unit_amount=500,
                reason="partner",
            ),
            lambda ops: ops.clear_custom_price(
                actor_user_id=ACTOR_ID, organization_id=ORG_ID, plan=BillingPlan.TEAM, reason="x"
            ),
            lambda ops: ops.move_to_current_price(
                actor_user_id=ACTOR_ID, organization_id=ORG_ID, reason="x"
            ),
            lambda ops: ops.move_all_to_current_price(
                actor_user_id=ACTOR_ID, plan=BillingPlan.TEAM, reason="x"
            ),
        ],
    )
    async def test_billing_off_refuses_before_the_database_or_stripe(self, action) -> None:
        session = fake_session()
        create, mover, closer = AsyncMock(), AsyncMock(), AsyncMock()

        with pytest.raises(BillingDisabledError):
            await action(PlatformPriceOperations(session, PriceCalls(create, mover, mover, closer)))

        session.execute.assert_not_awaited()
        session.scalar.assert_not_awaited()
        create.assert_not_awaited()
        mover.assert_not_awaited()
        closer.assert_not_awaited()

    @pytest.mark.parametrize(
        ("changes", "field"),
        [
            ({"plan": None}, "plan"),
            ({"plan": BillingPlan.FREE}, "plan"),
            ({"unit_amount": 0}, "unit_amount"),
            ({"unit_amount": MAX_UNIT_AMOUNT + 1}, "unit_amount"),
            ({"reason": "  "}, "reason"),
        ],
    )
    async def test_an_input_it_cannot_price_is_refused_before_stripe(
        self, ops: Ops, changes: dict[str, Any], field: str
    ) -> None:
        with pytest.raises(ValidationError) as refused:
            await ops.set(**changes)

        assert refused.value.field == field
        ops.create.assert_not_awaited()
        ops.rate_limit.assert_not_awaited()

    async def test_the_price_ceiling_reads_as_money(self, ops: Ops) -> None:
        with pytest.raises(ValidationError) as refused:
            await ops.set(MAX_UNIT_AMOUNT + 1)

        assert refused.value.message == "A price can be at most 999,999.99 EUR per seat."


class TestOperatorBudgets:
    @pytest.mark.parametrize(
        "action",
        [
            lambda ops: ops.set(),
            lambda ops: ops.clear(),
            lambda ops: ops.operations().move_to_current_price(
                actor_user_id=ACTOR_ID, organization_id=ORG_ID, reason="new prices"
            ),
        ],
        ids=["set", "clear", "move"],
    )
    async def test_each_price_call_spends_the_operator_s_price_budget(
        self, ops: Ops, action
    ) -> None:
        ops.account.return_value = _account()

        await action(ops)

        assert ops.budgets() == [f"rl:billing:operator_price:user:{ACTOR_ID}"]

    async def test_moving_a_plan_spends_the_tighter_move_all_budget(self, ops: Ops) -> None:
        with (
            patch.object(PlatformPriceOperations, "_behind", AsyncMock(return_value=[])),
            patch(f"{_PLATFORM}.write_audit_event", AsyncMock()),
        ):
            await ops.operations().move_all_to_current_price(
                actor_user_id=ACTOR_ID, plan=BillingPlan.TEAM, reason="spring prices"
            )

        assert ops.budgets() == [f"rl:billing:operator_move_all:user:{ACTOR_ID}"]
        assert OPERATOR_MOVE_ALL_BUDGET.per_user < OPERATOR_PRICE_BUDGET.per_user

    async def test_a_spent_budget_refuses_before_stripe(self, ops: Ops) -> None:
        ops.rate_limit.side_effect = RateLimitExceededError(
            resource="billing operator_price (per user)", limit=30, window_seconds=600
        )

        with pytest.raises(RateLimitExceededError):
            await ops.set()

        ops.create.assert_not_awaited()


class TestSetCustomPrice:
    async def test_stripe_creates_the_price_after_the_read_is_released_then_it_is_stored(
        self, ops: Ops
    ) -> None:
        async def create(*_args: Any) -> str:
            ops.session.commit.assert_awaited_once()
            ops.session.execute.assert_not_awaited()
            return "price_custom"

        ops.create.side_effect = create

        assert await ops.set() == "row"

        ops.create.assert_awaited_once_with(ORG_ID, BillingPlan.TEAM, 500)
        ops.session.execute.assert_awaited_once()
        kwargs = ops.audit.await_args.kwargs
        assert (kwargs["tenant_action"], kwargs["platform_action"]) == (
            Action.BILLING_CUSTOM_PRICE_SET,
            Action.SYSTEM_BILLING_CUSTOM_PRICE_SET,
        )
        assert kwargs["details"] == {
            "plan": "team",
            "unit_amount": 500,
            "previous_unit_amount": None,
        }
        assert kwargs["operator_details"] == {"reason": "design partner"}

    async def test_a_refused_stripe_price_stores_nothing(self, ops: Ops) -> None:
        ops.create.side_effect = BillingProviderUnavailableError()

        with pytest.raises(BillingProviderUnavailableError):
            await ops.set()

        ops.session.execute.assert_not_awaited()
        ops.audit.assert_not_awaited()
        ops.mover.assert_not_awaited()
        ops.closer.assert_not_awaited()

    async def test_the_same_amount_again_creates_and_stores_nothing(self, ops: Ops) -> None:
        ops.held.return_value = BillingCustomPrice(
            organization_id=ORG_ID,
            plan=BillingPlan.TEAM,
            unit_amount=500,
            stripe_price_id="price_custom",
        )
        ops.account.return_value = _open_checkout()

        await ops.set()

        ops.create.assert_not_awaited()
        ops.audit.assert_not_awaited()
        ops.closer.assert_not_awaited()

    async def test_a_live_subscription_on_the_plan_moves_to_it(self, ops: Ops) -> None:
        ops.account.return_value = _account()

        await ops.set()

        # A custom price never applies the current terms.
        ops.mover.assert_awaited_once_with(_move("design partner", price="price_custom"))

    async def test_an_open_checkout_is_closed_once_the_new_price_is_stored(self, ops: Ops) -> None:
        ops.account.return_value = _open_checkout()

        async def close(*_args: Any) -> None:
            ops.audit.assert_awaited_once()
            # Queued after the commit, holding nothing.
            assert ops.session.commit.await_count == 3

        ops.closer.side_effect = close

        await ops.set()

        ops.closer.assert_awaited_once_with(ORG_ID, BillingPlan.TEAM)

    @pytest.mark.parametrize(
        "account",
        [
            None,
            _account(),
            _open_checkout(pending_checkout_expires_at=datetime.now(UTC) - timedelta(minutes=1)),
        ],
        ids=["no_account", "no_checkout", "expired_checkout"],
    )
    async def test_no_open_checkout_queues_no_close(
        self, ops: Ops, account: BillingAccount | None
    ) -> None:
        ops.account.return_value = account

        await ops.set()

        ops.closer.assert_not_awaited()

    @pytest.mark.parametrize(
        "account",
        [
            None,
            _account(status=BillingStatus.CANCELED),
            _account(plan=BillingPlan.BUSINESS),
            _account(stripe_price_id="price_custom"),
        ],
        ids=["no_account", "ended", "another_plan", "already_on_it"],
    )
    async def test_nothing_moves_without_a_live_subscription_behind_on_the_plan(
        self, ops: Ops, account: BillingAccount | None
    ) -> None:
        ops.account.return_value = account

        await ops.set()

        ops.mover.assert_not_awaited()

    async def test_a_failed_move_leaves_the_stored_price_and_answers_the_row(self, ops: Ops) -> None:
        ops.account.return_value = _account()
        ops.mover.side_effect = BillingProviderUnavailableError()

        assert await ops.set() == "row"

        ops.audit.assert_awaited_once()


class TestClearAndMove:
    async def test_clearing_nothing_writes_nothing(self, ops: Ops) -> None:
        ops.account.return_value = _open_checkout()

        answer = await ops.clear()

        assert answer == "row"
        ops.session.rollback.assert_awaited_once()
        ops.audit.assert_not_awaited()
        ops.mover.assert_not_awaited()
        ops.closer.assert_not_awaited()

    async def test_clearing_moves_a_live_subscription_back_to_the_list_price(self, ops: Ops) -> None:
        ops.held.return_value = BillingCustomPrice(
            id=generate_id(),
            organization_id=ORG_ID,
            plan=BillingPlan.TEAM,
            unit_amount=500,
            stripe_price_id="price_custom",
        )
        ops.account.return_value = _account(stripe_price_id="price_custom")
        ops.prices.return_value = PRICES

        await ops.clear()

        kwargs = ops.audit.await_args.kwargs
        assert kwargs["tenant_action"] == Action.BILLING_CUSTOM_PRICE_CLEARED
        assert kwargs["details"] == {"plan": "team", "unit_amount": 500}
        assert kwargs["operator_details"] == {"reason": "ended"}
        ops.mover.assert_awaited_once_with(_move("ended", price="price_team"))

    async def test_clearing_closes_an_open_checkout_at_the_custom_price(self, ops: Ops) -> None:
        ops.held.return_value = BillingCustomPrice(
            id=generate_id(),
            organization_id=ORG_ID,
            plan=BillingPlan.TEAM,
            unit_amount=500,
            stripe_price_id="price_custom",
        )
        ops.account.return_value = _open_checkout()

        await ops.clear()

        ops.closer.assert_awaited_once_with(ORG_ID, BillingPlan.TEAM)

    async def test_a_move_needs_a_live_subscription(self, ops: Ops) -> None:
        with pytest.raises(BillingNoSubscriptionError):
            await ops.operations().move_to_current_price(
                actor_user_id=ACTOR_ID, organization_id=ORG_ID, reason="new prices"
            )

        ops.mover.assert_not_awaited()

    async def test_a_move_waits_for_the_job_after_releasing_the_read(self, ops: Ops) -> None:
        ops.account.return_value = _account()

        async def move(*_args: Any, **_kwargs: Any) -> bool:
            ops.session.commit.assert_awaited_once()
            return True

        ops.mover.side_effect = move

        assert (
            await ops.operations().move_to_current_price(
                actor_user_id=ACTOR_ID, organization_id=ORG_ID, reason="new prices"
            )
            == "row"
        )
        # The price the operator saw goes with the move, so the job can tell it changed.
        ops.mover.assert_awaited_once_with(_move("new prices", price="price_custom"))

    async def test_a_move_applying_the_current_terms_carries_the_version_it_saw(
        self, ops: Ops, stored_terms: list[TermsVersion]
    ) -> None:
        current = terms_version(BillingPlan.TEAM, 3)
        stored_terms.extend([terms_version(BillingPlan.TEAM, 2), current])
        ops.account.return_value = _account()

        await ops.operations().move_to_current_price(
            actor_user_id=ACTOR_ID,
            organization_id=ORG_ID,
            reason="new limits",
            apply_current_terms=True,
        )

        ops.mover.assert_awaited_once_with(
            _move("new limits", price="price_custom", apply=True, terms=current.id)
        )

    async def test_moving_a_plan_queues_every_batch_with_the_price_each_should_pay(
        self, ops: Ops, stored_terms: list[TermsVersion]
    ) -> None:
        current = terms_version(BillingPlan.TEAM, 2, price_id="price_team_v2")
        stored_terms.append(current)
        first, second, third = generate_id(), generate_id(), generate_id()
        batches = [[(first, None), (second, "price_custom_b")], [(third, None)]]
        ops.queue.side_effect = [True, False, True]
        with (
            patch(f"{_PLATFORM}.MOVE_ALL_BATCH", 2),
            patch.object(
                PlatformPriceOperations, "_behind", AsyncMock(side_effect=batches)
            ) as behind,
            patch(f"{_PLATFORM}.write_audit_event", AsyncMock()) as audit,
        ):
            queued = await ops.operations().move_all_to_current_price(
                actor_user_id=ACTOR_ID,
                plan=BillingPlan.TEAM,
                reason="spring prices",
                apply_current_terms=True,
            )

        assert queued == 2
        assert [call.args[1] for call in behind.await_args_list] == [None, second]
        moves = [call.args[0] for call in ops.queue.await_args_list]
        assert [move.organization_id for move in moves] == [first, second, third]
        assert [move.expected_price_id for move in moves] == [
            "price_team_v2",
            "price_custom_b",
            "price_team_v2",
        ]
        assert {(move.apply_current_terms, move.expected_terms_id) for move in moves} == {
            (True, current.id)
        }
        kwargs = audit.await_args.kwargs
        assert (kwargs["organization_id"], kwargs["action"]) == (
            None,
            Action.SYSTEM_BILLING_PRICE_MOVES_QUEUED,
        )
        assert kwargs["details"] == {
            "plan": "team",
            "queued": 2,
            "apply_current_terms": True,
            "reason": "spring prices",
        }


class TestEgress:
    async def test_a_terms_price_is_created_by_the_waited_job(self) -> None:
        with patch.object(
            egress, "call_billing_job", AsyncMock(return_value={"price_id": "price_v2"})
        ) as call:
            assert await egress.create_terms_price(BillingPlan.TEAM, 2, 800) == "price_v2"

        assert call.await_args.args == (
            CREATE_TERMS_PRICE,
            {"plan": "TEAM", "version": 2, "unit_amount": 800},
        )

    async def test_an_answer_without_a_price_id_is_provider_unavailable(self) -> None:
        with (
            patch.object(egress, "call_billing_job", AsyncMock(return_value={"price_id": 7})),
            pytest.raises(BillingProviderUnavailableError),
        ):
            await egress.create_custom_price(ORG_ID, BillingPlan.TEAM, 500)

    @pytest.mark.parametrize(
        ("outcome", "queued"),
        [
            (JobEnqueueOutcome.ENQUEUED, True),
            (JobEnqueueOutcome.DEDUPLICATED, False),
            (JobEnqueueOutcome.UNAVAILABLE, False),
        ],
    )
    async def test_a_queued_move_counts_only_once_enqueued(
        self, outcome: JobEnqueueOutcome, queued: bool
    ) -> None:
        terms_id = generate_id()
        enqueue = AsyncMock(return_value=JobEnqueueResult(job=None, outcome=outcome))
        with patch.object(egress, "enqueue_job_reconnecting", enqueue):
            move = _move("spring", price="price_team", apply=True, terms=terms_id)
            assert await egress.queue_price_move(move) is queued

        assert enqueue.await_args.args == (MOVE_PRICE,)
        assert enqueue.await_args.kwargs == {
            # One per organization, so a second confirm adds nothing while the first is queued.
            "_job_id": price_move_job_id(ORG_ID),
            "organization_id": str(ORG_ID),
            "actor_user_id": str(ACTOR_ID),
            "reason": "spring",
            "apply_current_terms": True,
            "expected_price_id": "price_team",
            "expected_terms_id": str(terms_id),
        }
        assert price_move_job_id(ORG_ID) == f"price-move:{ORG_ID}"

    async def test_a_queue_failure_is_not_counted_and_does_not_stop_the_rest(self) -> None:
        with patch.object(
            egress, "enqueue_job_reconnecting", AsyncMock(side_effect=ConnectionError())
        ):
            assert await egress.queue_price_move(_move("spring", price=None)) is False

    async def test_a_stale_checkout_close_is_queued_and_a_queue_outage_is_tolerated(
        self,
    ) -> None:
        enqueue = AsyncMock(
            return_value=JobEnqueueResult(job=MagicMock(), outcome=JobEnqueueOutcome.ENQUEUED)
        )
        with patch.object(egress, "enqueue_job_reconnecting", enqueue):
            await egress.queue_stale_checkout_close(ORG_ID, BillingPlan.TEAM)

        assert enqueue.await_args.args == (CLOSE_STALE_CHECKOUT,)
        assert enqueue.await_args.kwargs == {"organization_id": str(ORG_ID), "plan": "TEAM"}
        with patch.object(
            egress, "enqueue_job_reconnecting", AsyncMock(side_effect=ConnectionError())
        ):
            await egress.queue_stale_checkout_close(ORG_ID, BillingPlan.TEAM)
