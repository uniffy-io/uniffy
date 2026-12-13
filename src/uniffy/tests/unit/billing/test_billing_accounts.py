"""The billing row is read fresh and locked in one place."""

from unittest.mock import AsyncMock, MagicMock

import pytest

from uniffy.core.models.billing import BillingAccount, BillingPlan, BillingStatus
from uniffy.core.types import generate_id
from uniffy.domains.billing.accounts import (
    get_billing_account,
    lock_billing_account,
    lock_billing_account_by_customer,
    stage_billing_account,
)
from uniffy.domains.billing.entitlements import (
    ENDED_OR_NONE_STATUSES,
    ENDED_STATUSES,
    PLAN_HOLDING_STATUSES,
)
from uniffy.domains.billing.overview import has_subscription

ORG_ID = generate_id()


def _session(account: BillingAccount | None = None) -> MagicMock:
    session = MagicMock()
    session.scalar = AsyncMock(return_value=account)
    session.execute = AsyncMock()
    return session


def _statement(session: MagicMock):
    return session.scalar.await_args.args[0]


class TestAccountRow:
    async def test_a_read_takes_no_lock_and_skips_the_session_cache(self) -> None:
        session = _session()

        await get_billing_account(session, ORG_ID)

        statement = _statement(session)
        assert statement._for_update_arg is None
        assert statement.get_execution_options()["populate_existing"] is True

    @pytest.mark.parametrize("shared", [False, True])
    async def test_a_lock_is_exclusive_unless_shared(self, shared: bool) -> None:
        session = _session()

        await lock_billing_account(session, ORG_ID, shared=shared)

        statement = _statement(session)
        assert statement._for_update_arg.read is shared
        assert statement.get_execution_options()["populate_existing"] is True

    async def test_no_customer_reads_nothing(self) -> None:
        session = _session()

        assert await lock_billing_account_by_customer(session, None) is None
        session.scalar.assert_not_awaited()

    async def test_staging_inserts_free_then_holds_the_row(self) -> None:
        account = BillingAccount(
            organization_id=ORG_ID, plan=BillingPlan.FREE, status=BillingStatus.NONE
        )
        session = _session(account)

        assert await stage_billing_account(session, ORG_ID) is account
        session.execute.assert_awaited_once()
        assert _statement(session)._for_update_arg.read is False


class TestStatusSets:
    def test_a_status_either_holds_the_plan_or_ended_never_both(self) -> None:
        assert PLAN_HOLDING_STATUSES.isdisjoint(ENDED_STATUSES)
        assert ENDED_STATUSES | {BillingStatus.NONE} == ENDED_OR_NONE_STATUSES

    @pytest.mark.parametrize("status", sorted(ENDED_OR_NONE_STATUSES))
    def test_an_ended_subscription_leaves_room_for_a_checkout(self, status: BillingStatus) -> None:
        account = BillingAccount(
            organization_id=ORG_ID, stripe_subscription_id="sub_1", plan=BillingPlan.TEAM
        )
        account.status = status

        assert has_subscription(account) is False
