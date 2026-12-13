"""Billing RPCs answer a self-hosted client with FAILED_PRECONDITION and reason billing_disabled."""

from collections.abc import AsyncGenerator, Awaitable, Callable, Iterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from connectrpc.code import Code
from connectrpc.errors import ConnectError
from uniffy_proto.billing.v1.billing_pb import BillingPlan as BillingPlanProto
from uniffy_proto.billing.v1.billing_pb import BillingPaymentIssue as BillingPaymentIssueProto
from uniffy_proto.billing.v1.billing_pb import (
    DiscardPendingChangeRequest,
    GetBillingRequest,
    StartCheckoutRequest,
    UpdateSubscriptionRequest,
)
from uniffy_proto.superadmin.v1.platform_billing_pb import ListBillingAccountsRequest

from uniffy.core.auth.principal import (
    AuthenticatedPrincipal,
    reset_current_principal,
    set_current_principal,
)
from uniffy.core.models.billing import BillingAccount, BillingPlan, BillingStatus
from uniffy.core.types import generate_id
from uniffy.domains.billing.calls import PaymentHold
from uniffy.domains.billing.converters import account_to_proto
from uniffy.domains.billing.errors import BillingReason
from uniffy.domains.billing.handlers import BillingHandlers
from uniffy.domains.billing.operations import BillingOperations
from uniffy.domains.billing.overview import account_state
from uniffy.domains.billing.pending import PaymentIssue
from uniffy.domains.billing.platform.converters import row_to_proto
from uniffy.domains.billing.platform.handlers import PlatformBillingHandlers
from uniffy.domains.billing.platform.rows import CustomPrice, PlatformBillingRow
from uniffy.domains.billing.terms import build_terms_book
from uniffy.transport.rpc import LoggingInterceptor, error_info_detail

USER_ID = generate_id()
ORG_ID = generate_id()
SHIPPED = build_terms_book(())


@pytest.fixture(autouse=True)
def principal() -> Iterator[None]:
    token = set_current_principal(
        AuthenticatedPrincipal(
            user_id=USER_ID,
            organization_id=ORG_ID,
            session_id=None,
            token_version=None,
            full_name="",
            avatar_key="",
        )
    )
    yield
    reset_current_principal(token)


@pytest.fixture
def sessions() -> Iterator[MagicMock]:
    session = MagicMock()
    session.execute = AsyncMock()
    session.scalar = AsyncMock()

    @asynccontextmanager
    async def open_session() -> AsyncGenerator[MagicMock]:
        yield session

    with (
        patch("uniffy.domains.billing.handlers.open_session", open_session),
        patch("uniffy.domains.billing.platform.handlers.open_session", open_session),
    ):
        yield session


async def _call(handler: Callable[[Any, Any], Awaitable[Any]], request: Any) -> ConnectError:
    context = SimpleNamespace(method=SimpleNamespace(name="billing.v1.BillingService/Call"))
    with pytest.raises(ConnectError) as refused:
        await LoggingInterceptor().intercept_unary(handler, request, context)
    return refused.value


@pytest.mark.parametrize(
    ("handler", "request_message"),
    [
        (BillingHandlers().get_billing, GetBillingRequest(organization_id=str(ORG_ID))),
        (
            BillingHandlers().start_checkout,
            StartCheckoutRequest(organization_id=str(ORG_ID), plan=BillingPlanProto.TEAM, seats=3),
        ),
        (PlatformBillingHandlers().list_billing_accounts, ListBillingAccountsRequest()),
    ],
)
async def test_a_self_hosted_deployment_refuses_typed_before_any_read(
    sessions: MagicMock, handler: Callable[[Any, Any], Awaitable[Any]], request_message: Any
) -> None:
    refused = await _call(handler, request_message)

    expected = error_info_detail(BillingReason.DISABLED.value)
    assert refused.code is Code.FAILED_PRECONDITION
    assert [(detail.type_name, detail.message_bytes) for detail in refused.details] == [
        (expected.type_name, expected.message_bytes)
    ]
    sessions.execute.assert_not_awaited()
    sessions.scalar.assert_not_awaited()


def test_the_tenant_view_of_a_comp_has_no_operator_reason() -> None:
    now = datetime.now(UTC)
    account = BillingAccount(
        organization_id=ORG_ID,
        plan=BillingPlan.FREE,
        status=BillingStatus.NONE,
        comp_plan=BillingPlan.BUSINESS,
        comp_seats=25,
        comp_until=now + timedelta(days=30),
        comp_reason="discount for a design partner",
    )

    message = account_to_proto(account_state(SHIPPED, account, now))

    assert message.effective_plan == BillingPlanProto.BUSINESS
    assert message.effective_seats == 25
    assert message.comp_plan == BillingPlanProto.BUSINESS
    assert "design partner" not in str(message)


def test_the_operator_row_names_the_combined_plan_and_seats() -> None:
    # A Business comp for 1 seat beside a paid Team subscription for 10 seats.
    now = datetime.now(UTC)
    account = BillingAccount(
        organization_id=ORG_ID,
        stripe_customer_id="cus_1",
        stripe_subscription_id="sub_1",
        plan=BillingPlan.TEAM,
        status=BillingStatus.ACTIVE,
        seats=10,
        comp_plan=BillingPlan.BUSINESS,
        comp_seats=1,
        comp_reason="design partner",
    )
    row = PlatformBillingRow(
        organization_id=ORG_ID,
        name="Acme",
        slug="acme",
        account=account_state(SHIPPED, account, now),
        active_members=4,
        max_members=10,
        storage_used_bytes=0,
        storage_quota_bytes=None,
        over_limit=False,
        custom_prices=(),
        price_behind=False,
    )

    message = row_to_proto(row)

    assert message.effective_plan == BillingPlanProto.BUSINESS
    assert message.effective_seats == 10
    assert (message.comp_plan, message.comp_seats) == (BillingPlanProto.BUSINESS, 1)
    # The comp hides the subscription's plan from the effective one, so it travels apart.
    assert message.subscription_plan == BillingPlanProto.TEAM


def test_the_operator_row_names_no_subscription_plan_without_a_live_subscription() -> None:
    now = datetime.now(UTC)
    account = BillingAccount(
        organization_id=ORG_ID,
        stripe_customer_id="cus_1",
        stripe_subscription_id="sub_1",
        plan=BillingPlan.TEAM,
        status=BillingStatus.CANCELED,
    )
    row = PlatformBillingRow(
        organization_id=ORG_ID,
        name="Acme",
        slug="acme",
        account=account_state(SHIPPED, account, now),
        active_members=1,
        max_members=5,
        storage_used_bytes=0,
        storage_quota_bytes=None,
        over_limit=False,
        custom_prices=(),
        price_behind=False,
    )

    assert not row_to_proto(row).has_field("subscription_plan")


def test_the_tenant_sees_extras_and_the_end_date_but_never_the_reason() -> None:
    now = datetime.now(UTC)
    until = now + timedelta(days=60)
    account = BillingAccount(
        organization_id=ORG_ID,
        stripe_customer_id="cus_1",
        stripe_subscription_id="sub_1",
        plan=BillingPlan.TEAM,
        status=BillingStatus.ACTIVE,
        seats=6,
        unit_amount=650,
        special_extra_members=20,
        special_extra_storage_gib=500,
        special_until=until,
        special_reason="launch partner",
    )

    message = account_to_proto(account_state(SHIPPED, account, now))

    assert (message.unit_amount, message.extra_members, message.extra_storage_gib) == (
        650,
        20,
        500,
    )
    assert message.has_field("special_until")
    assert "launch partner" not in str(message)


def test_the_operator_row_carries_special_terms_prices_and_pins() -> None:
    now = datetime.now(UTC)
    account = BillingAccount(
        organization_id=ORG_ID,
        special_min_seats=2,
        special_max_seats=80,
        special_reason="pilot",
        special_set_at=now,
    )
    row = PlatformBillingRow(
        organization_id=ORG_ID,
        name="Acme",
        slug="acme",
        account=account_state(SHIPPED, account, now),
        active_members=1,
        max_members=5,
        storage_used_bytes=0,
        storage_quota_bytes=None,
        over_limit=False,
        custom_prices=(CustomPrice(plan=BillingPlan.TEAM, unit_amount=500, created_at=now),),
        price_behind=True,
    )

    message = row_to_proto(row)

    special = message.special_terms
    assert (special.min_seats, special.max_seats, special.reason) == (2, 80, "pilot")
    assert not special.has_field("extra_members")
    assert [(price.plan, price.unit_amount) for price in message.custom_prices] == [
        (BillingPlanProto.TEAM, 500)
    ]
    assert message.price_behind is True


def _waiting_account(expires_at: datetime) -> BillingAccount:
    return BillingAccount(
        organization_id=ORG_ID,
        stripe_customer_id="cus_1",
        stripe_subscription_id="sub_1",
        plan=BillingPlan.TEAM,
        status=BillingStatus.ACTIVE,
        seats=5,
        pending_change_plan=BillingPlan.BUSINESS,
        pending_change_seats=6,
        pending_change_expires_at=expires_at,
        pending_change_invoice_id="in_wait",
    )


def test_the_owner_page_sees_the_waiting_change_until_it_expires() -> None:
    now = datetime.now(UTC)
    account = _waiting_account(now + timedelta(hours=20))

    message = account_to_proto(account_state(SHIPPED, account, now))
    expired = account_to_proto(account_state(SHIPPED, account, now + timedelta(hours=21)))

    assert (message.plan, message.seats) == (BillingPlanProto.TEAM, 5)
    assert (message.pending_plan, message.pending_seats, message.pending_invoice_id) == (
        BillingPlanProto.BUSINESS,
        6,
        "in_wait",
    )
    assert message.has_field("pending_expires_at")
    for field in ("pending_plan", "pending_seats", "pending_expires_at", "pending_invoice_id"):
        assert not expired.has_field(field)


async def test_a_waiting_change_answers_with_the_hosted_page_and_the_reason(
    sessions: MagicMock,
) -> None:
    now = datetime.now(UTC)
    state = account_state(SHIPPED, _waiting_account(now + timedelta(hours=20)), now)
    hold = PaymentHold(
        issue=PaymentIssue.AUTHENTICATION_REQUIRED, url="https://invoice.stripe.com/i/1"
    )
    with patch.object(
        BillingOperations, "update_subscription", AsyncMock(return_value=(state, hold))
    ):
        response = await BillingHandlers().update_subscription(
            UpdateSubscriptionRequest(organization_id=str(ORG_ID), seats=6), MagicMock()
        )

    assert response.payment_pending is True
    assert response.payment_issue == BillingPaymentIssueProto.AUTHENTICATION_REQUIRED
    assert response.payment_url == "https://invoice.stripe.com/i/1"
    assert response.account.pending_seats == 6


async def test_an_applied_change_answers_without_a_payment_page(sessions: MagicMock) -> None:
    now = datetime.now(UTC)
    state = account_state(SHIPPED, _waiting_account(now - timedelta(minutes=1)), now)
    with patch.object(
        BillingOperations, "update_subscription", AsyncMock(return_value=(state, None))
    ):
        response = await BillingHandlers().update_subscription(
            UpdateSubscriptionRequest(organization_id=str(ORG_ID), seats=6), MagicMock()
        )

    assert response.payment_pending is False
    assert not response.has_field("payment_url")
    assert response.payment_issue == BillingPaymentIssueProto.UNSPECIFIED


async def test_keeping_the_plan_answers_whether_a_change_was_dropped(sessions: MagicMock) -> None:
    now = datetime.now(UTC)
    state = account_state(SHIPPED, _waiting_account(now - timedelta(minutes=1)), now)
    with patch.object(
        BillingOperations, "discard_pending_change", AsyncMock(return_value=(True, state))
    ) as discard:
        response = await BillingHandlers().discard_pending_change(
            DiscardPendingChangeRequest(organization_id=str(ORG_ID)), MagicMock()
        )

    assert response.discarded is True
    assert not response.account.has_field("pending_seats")
    assert discard.await_args.args == (USER_ID, ORG_ID)
