"""Publishing plan terms refuses what it cannot store before Stripe or the database is touched,
and the price operations answer only an operator on a billing deployment.
"""

from collections.abc import Callable, Iterator
from dataclasses import replace
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from connectrpc.code import Code
from connectrpc.errors import ConnectError
from uniffy_proto.billing.v1.billing_pb import BillingPlan as BillingPlanProto
from uniffy_proto.superadmin.v1.platform_billing_pb import (
    ClearCustomPriceRequest,
    ListPlanTermsRequest,
    MoveAllToCurrentPriceRequest,
    MoveToCurrentPriceRequest,
    PublishPlanTermsRequest,
    SetCustomPriceRequest,
    SetSpecialTermsRequest,
)

from uniffy.core.auth.principal import (
    AuthenticatedPrincipal,
    reset_current_principal,
    set_current_principal,
)
from uniffy.core.errors import PermissionDeniedError, RateLimitExceededError, ValidationError
from uniffy.core.models.billing import BillingPlan
from uniffy.core.types import generate_id
from uniffy.domains.billing.budgets import OPERATOR_PRICE_BUDGET, OPERATOR_PUBLISH_BUDGET
from uniffy.domains.billing.catalog import BILLING_CATALOG, MAX_UNIT_AMOUNT, PlanTerms
from uniffy.domains.billing.errors import (
    BillingDisabledError,
    BillingProviderUnavailableError,
    BillingReason,
    BillingTermsBelowFreeError,
)
from uniffy.domains.billing.platform.egress import EGRESS_PRICE_CALLS
from uniffy.domains.billing.platform.handlers import PlatformBillingHandlers
from uniffy.domains.billing.platform.prices import PlatformPriceOperations
from uniffy.domains.billing.platform.terms import PlatformTermsOperations
from uniffy.domains.billing.terms import TermsVersion, ensure_plan_terms
from uniffy.tests.unit.billing.fakes import fake_session, session_opener, terms_version
from uniffy.transport.rpc import LoggingInterceptor, error_info_detail

_MODULE = "uniffy.domains.billing.platform.terms"
_BUDGETS = "uniffy.domains.billing.budgets"
ADMIN_ID = generate_id()
TEAM = BILLING_CATALOG.plan(BillingPlan.TEAM).defaults
FREE = BILLING_CATALOG.plan(BillingPlan.FREE).defaults


@pytest.fixture
def operator(enable_billing: Callable[..., None]) -> Iterator[AsyncMock]:
    enable_billing()
    with patch(f"{_MODULE}.require_system_admin", AsyncMock()) as gate:
        yield gate


async def _no_price(plan: BillingPlan, version: int, unit_amount: int) -> str:
    raise AssertionError("no Stripe price was expected")


async def _publish(
    session: MagicMock,
    plan: BillingPlan | None,
    terms: PlanTerms,
    *,
    create_price: Callable[..., Any] = _no_price,
    note: str = "raise storage",
) -> Any:
    return await PlatformTermsOperations(session, create_price).publish(
        actor_user_id=ADMIN_ID, plan=plan, terms=terms, note=note
    )


class TestPublishRefusals:
    async def test_billing_off_refuses_before_the_database(self) -> None:
        session = fake_session()

        with pytest.raises(BillingDisabledError):
            await _publish(session, BillingPlan.FREE, FREE)

        session.scalar.assert_not_awaited()
        session.execute.assert_not_awaited()

    async def test_a_tenant_admin_is_not_an_operator(
        self, enable_billing: Callable[..., None]
    ) -> None:
        enable_billing()
        session = fake_session()
        gate = AsyncMock(side_effect=PermissionDeniedError("Requires system admin privileges"))
        with patch(f"{_MODULE}.require_system_admin", gate), pytest.raises(PermissionDeniedError):
            await _publish(session, BillingPlan.FREE, FREE)

        session.add.assert_not_called()

    @pytest.mark.parametrize(
        ("plan", "terms", "field"),
        [
            (None, FREE, "plan"),
            (BillingPlan.TEAM, replace(TEAM, unit_amount=0), "unit_amount"),
            (BillingPlan.TEAM, replace(TEAM, min_seats=8, max_seats=6), "min_seats"),
            (BillingPlan.TEAM, replace(TEAM, member_cap=10), "member_cap"),
            (BillingPlan.FREE, replace(FREE, unit_amount=100), "unit_amount"),
            (BillingPlan.FREE, replace(FREE, min_seats=1, max_seats=5), "min_seats"),
            (BillingPlan.FREE, replace(FREE, member_cap=0), "member_cap"),
        ],
    )
    async def test_bounds_refuse_before_stripe_or_a_write(
        self, operator: AsyncMock, plan: BillingPlan | None, terms: PlanTerms, field: str
    ) -> None:
        session = fake_session()
        create_price = AsyncMock()

        with pytest.raises(ValidationError) as refused:
            await _publish(session, plan, terms, create_price=create_price)

        assert refused.value.field == field
        create_price.assert_not_awaited()
        session.add.assert_not_called()

    async def test_the_note_is_required(self, operator: AsyncMock) -> None:
        with pytest.raises(ValidationError):
            await _publish(fake_session(), BillingPlan.FREE, FREE, note="  ")

    @pytest.mark.parametrize(
        ("plan", "terms"),
        [
            (BillingPlan.FREE, replace(FREE, member_cap=6)),
            (BillingPlan.FREE, replace(FREE, storage_gib=2000)),
            (BillingPlan.TEAM, replace(TEAM, min_seats=4)),
            (
                BillingPlan.BUSINESS,
                replace(BILLING_CATALOG.plan(BillingPlan.BUSINESS).defaults, storage_gib=1),
            ),
        ],
        ids=["free-members-above-paid", "free-storage-above-paid", "team-below", "business-below"],
    )
    async def test_no_paid_plan_may_fall_below_free_at_its_minimum(
        self, operator: AsyncMock, plan: BillingPlan, terms: PlanTerms
    ) -> None:
        session = fake_session()
        create_price = AsyncMock()

        with pytest.raises(BillingTermsBelowFreeError) as refused:
            await _publish(session, plan, terms, create_price=create_price)

        assert refused.value.error_reason == BillingReason.TERMS_BELOW_FREE
        create_price.assert_not_awaited()
        session.add.assert_not_called()

    async def test_the_floor_is_checked_against_the_stored_current_terms(
        self, operator: AsyncMock, stored_terms: list[TermsVersion]
    ) -> None:
        # Free was raised to 8 members, so Team may no longer start at five seats.
        stored_terms.append(terms_version(BillingPlan.FREE, 2, member_cap=8))

        with pytest.raises(BillingTermsBelowFreeError):
            await _publish(fake_session(), BillingPlan.TEAM, replace(TEAM, storage_gib=300))

    async def test_a_paid_version_whose_stripe_price_fails_stores_nothing(
        self, operator: AsyncMock, stored_terms: list[TermsVersion]
    ) -> None:
        stored_terms.append(terms_version(BillingPlan.TEAM, 3))
        session = fake_session()
        create_price = AsyncMock(side_effect=BillingProviderUnavailableError())
        raised = replace(TEAM, unit_amount=800)

        with pytest.raises(BillingProviderUnavailableError):
            await _publish(session, BillingPlan.TEAM, raised, create_price=create_price)

        create_price.assert_awaited_once_with(BillingPlan.TEAM, 4, 800)
        session.add.assert_not_called()

    async def test_a_price_beyond_what_stripe_takes_refuses_before_stripe(
        self, operator: AsyncMock
    ) -> None:
        create_price = AsyncMock()

        with pytest.raises(ValidationError) as refused:
            await _publish(
                fake_session(),
                BillingPlan.TEAM,
                replace(TEAM, unit_amount=MAX_UNIT_AMOUNT + 1),
                create_price=create_price,
            )

        assert refused.value.field == "unit_amount"
        create_price.assert_not_awaited()


class TestPublishBudget:
    async def test_a_publish_spends_the_operator_s_tight_budget_before_stripe(
        self, operator: AsyncMock
    ) -> None:
        create_price = AsyncMock()
        spent = RateLimitExceededError(
            resource="billing operator_publish (per user)", limit=6, window_seconds=600
        )
        with (
            patch(f"{_BUDGETS}.check_rate_limit", AsyncMock(side_effect=spent)) as limit,
            pytest.raises(RateLimitExceededError),
        ):
            await _publish(
                fake_session(),
                BillingPlan.TEAM,
                replace(TEAM, unit_amount=800),
                create_price=create_price,
            )

        assert limit.await_args.kwargs["key"] == f"rl:billing:operator_publish:user:{ADMIN_ID}"
        create_price.assert_not_awaited()
        assert OPERATOR_PUBLISH_BUDGET.per_user < OPERATOR_PRICE_BUDGET.per_user

    async def test_terms_it_refuses_spend_nothing(self, operator: AsyncMock) -> None:
        with (
            patch(f"{_BUDGETS}.check_rate_limit", AsyncMock()) as limit,
            pytest.raises(ValidationError),
        ):
            await _publish(fake_session(), BillingPlan.TEAM, replace(TEAM, unit_amount=0))

        limit.assert_not_awaited()


@pytest.fixture
def principal() -> Iterator[None]:
    token = set_current_principal(
        AuthenticatedPrincipal(
            user_id=ADMIN_ID,
            organization_id=None,
            session_id=None,
            token_version=None,
            full_name="",
            avatar_key="",
        )
    )
    yield
    reset_current_principal(token)


@pytest.fixture
def handler_session(principal: None) -> Iterator[MagicMock]:
    session = fake_session()

    class Opener:
        async def __aenter__(self) -> MagicMock:
            return session

        async def __aexit__(self, *exc: object) -> None:
            return None

    with patch("uniffy.domains.billing.platform.handlers.open_session", lambda: Opener()):
        yield session


async def _refusal(handler: Callable[[Any, Any], Any], request: Any) -> ConnectError:
    context = SimpleNamespace(method=SimpleNamespace(name="superadmin.v1.PlatformBilling/Call"))
    with pytest.raises(ConnectError) as refused:
        await LoggingInterceptor().intercept_unary(handler, request, context)
    return refused.value


_HANDLERS = PlatformBillingHandlers()
_PRICE_CALLS = [
    (
        _HANDLERS.set_custom_price,
        SetCustomPriceRequest(
            organization_id=str(generate_id()), plan=BillingPlanProto.TEAM, unit_amount=500
        ),
    ),
    (
        _HANDLERS.clear_custom_price,
        ClearCustomPriceRequest(organization_id=str(generate_id()), plan=BillingPlanProto.TEAM),
    ),
    (_HANDLERS.move_to_current_price, MoveToCurrentPriceRequest(organization_id=str(generate_id()))),
    (_HANDLERS.move_all_to_current_price, MoveAllToCurrentPriceRequest(plan=BillingPlanProto.TEAM)),
]


class TestHandlers:
    @pytest.mark.parametrize(
        ("handler", "request_message"),
        [
            *_PRICE_CALLS,
            (_HANDLERS.list_plan_terms, ListPlanTermsRequest()),
            (_HANDLERS.publish_plan_terms, PublishPlanTermsRequest(plan=BillingPlanProto.FREE)),
            (
                _HANDLERS.set_special_terms,
                SetSpecialTermsRequest(organization_id=str(generate_id()), extra_members=3),
            ),
        ],
    )
    async def test_billing_off_refuses_every_new_call_typed(
        self, handler_session: MagicMock, handler: Any, request_message: Any
    ) -> None:
        refused = await _refusal(handler, request_message)

        expected = error_info_detail(BillingReason.DISABLED.value)
        assert refused.code is Code.FAILED_PRECONDITION
        assert [(detail.type_name, detail.message_bytes) for detail in refused.details] == [
            (expected.type_name, expected.message_bytes)
        ]
        handler_session.scalar.assert_not_awaited()

    @pytest.mark.parametrize(("handler", "request_message"), _PRICE_CALLS)
    async def test_price_calls_refuse_a_tenant_admin_before_stripe(
        self,
        enable_billing: Callable[..., None],
        handler_session: MagicMock,
        handler: Any,
        request_message: Any,
    ) -> None:
        enable_billing()
        with (
            patch(
                "uniffy.domains.billing.platform.prices.require_system_admin",
                AsyncMock(side_effect=PermissionDeniedError("Requires system admin privileges")),
            ),
            patch("uniffy.domains.billing.platform.egress.call_billing_job", AsyncMock()) as call,
        ):
            refused = await _refusal(handler, request_message)

        assert refused.code is Code.PERMISSION_DENIED
        call.assert_not_awaited()

    async def test_move_all_answers_how_many_moves_it_queued(
        self, enable_billing: Callable[..., None], handler_session: MagicMock
    ) -> None:
        enable_billing()
        request_message = MoveAllToCurrentPriceRequest(
            plan=BillingPlanProto.TEAM, reason="spring prices", apply_current_terms=True
        )
        with (
            patch.object(
                PlatformPriceOperations, "move_all_to_current_price", AsyncMock(return_value=3)
            ) as move_all,
            patch.object(PlatformPriceOperations, "__init__", return_value=None) as init,
        ):
            response = await _HANDLERS.move_all_to_current_price(request_message, MagicMock())

        assert response.queued == 3
        assert init.call_args.args[1] is EGRESS_PRICE_CALLS
        assert move_all.await_args.kwargs == {
            "actor_user_id": ADMIN_ID,
            "plan": BillingPlan.TEAM,
            "reason": "spring prices",
            "apply_current_terms": True,
        }

    async def test_one_seat_bound_alone_is_refused(
        self, enable_billing: Callable[..., None], handler_session: MagicMock
    ) -> None:
        enable_billing()
        request_message = SetSpecialTermsRequest(organization_id=str(generate_id()), min_seats=2)

        with patch("uniffy.domains.billing.platform.operations.require_system_admin", AsyncMock()):
            refused = await _refusal(_HANDLERS.set_special_terms, request_message)

        assert refused.code is Code.INVALID_ARGUMENT
        handler_session.execute.assert_not_awaited()


class TestSeed:
    async def test_billing_off_opens_no_session_and_seeds_nothing(self) -> None:
        opened = MagicMock()
        with patch("uniffy.domains.billing.terms.open_session", opened):
            await ensure_plan_terms()

        opened.assert_not_called()

    async def test_billing_on_seeds_the_shipped_terms_and_commits(
        self, enable_billing: Callable[..., None]
    ) -> None:
        enable_billing()
        session = fake_session()
        with patch("uniffy.domains.billing.terms.open_session", session_opener(session)):
            await ensure_plan_terms()

        session.execute.assert_awaited_once()
        session.commit.assert_awaited_once()
