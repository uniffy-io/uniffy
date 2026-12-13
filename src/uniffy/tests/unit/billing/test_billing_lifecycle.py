"""Organization deletion and restore reach billing only when it is on."""

from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from uniffy.core.jobs import JobEnqueueOutcome, JobEnqueueResult
from uniffy.core.models.billing import BillingAccount, BillingPlan, BillingStatus
from uniffy.core.types import generate_id
from uniffy.domains.billing.entitlements import EntitlementSource
from uniffy.domains.billing.jobs.contracts import CANCEL_FOR_DELETED_ORG, cancel_job_id
from uniffy.domains.billing.lifecycle import (
    queue_deleted_organization_cancel,
    stage_restored_organization_caps,
)

_MODULE = "uniffy.domains.billing.lifecycle"


def _account(**fields: object) -> BillingAccount:
    return BillingAccount(organization_id=generate_id(), **fields)


def _live() -> BillingAccount:
    return _account(
        stripe_subscription_id="sub_test",
        plan=BillingPlan.TEAM,
        status=BillingStatus.ACTIVE,
        seats=4,
    )


def _checkout(expires_in: timedelta) -> BillingAccount:
    return _account(
        status=BillingStatus.NONE,
        pending_checkout_session_id="cs_test",
        pending_checkout_expires_at=datetime.now(UTC) + expires_in,
    )


class TestDeletedOrganizationCancel:
    async def test_billing_off_reads_and_queues_nothing(self) -> None:
        load = AsyncMock()
        enqueue = AsyncMock()
        with (
            patch(f"{_MODULE}.get_billing_account", load),
            patch(f"{_MODULE}.enqueue_job_reconnecting", enqueue),
        ):
            await queue_deleted_organization_cancel(MagicMock(), generate_id())

        load.assert_not_awaited()
        enqueue.assert_not_awaited()

    @pytest.mark.parametrize(
        "account",
        [_live(), _checkout(timedelta(minutes=30))],
        ids=["live_subscription", "open_checkout"],
    )
    async def test_queues_the_stop_for_anything_still_billing(
        self, enable_billing: Callable[..., None], account: BillingAccount
    ) -> None:
        enable_billing()
        org_id = generate_id()
        enqueue = AsyncMock(
            return_value=JobEnqueueResult(job=MagicMock(), outcome=JobEnqueueOutcome.ENQUEUED)
        )
        with (
            patch(f"{_MODULE}.get_billing_account", AsyncMock(return_value=account)),
            patch(f"{_MODULE}.enqueue_job_reconnecting", enqueue),
        ):
            await queue_deleted_organization_cancel(MagicMock(), org_id)

        # The same job id as the reconcile sweep, so the two never queue the cancel twice.
        enqueue.assert_awaited_once_with(
            CANCEL_FOR_DELETED_ORG, _job_id=cancel_job_id(org_id), organization_id=str(org_id)
        )

    @pytest.mark.parametrize(
        "account",
        [
            None,
            _account(status=BillingStatus.CANCELED, stripe_subscription_id="sub"),
            _checkout(-timedelta(minutes=1)),
        ],
        ids=["no_account", "ended_subscription", "lapsed_checkout"],
    )
    async def test_nothing_to_cancel_queues_nothing(
        self, enable_billing: Callable[..., None], account: BillingAccount | None
    ) -> None:
        enable_billing()
        enqueue = AsyncMock()
        with (
            patch(f"{_MODULE}.get_billing_account", AsyncMock(return_value=account)),
            patch(f"{_MODULE}.enqueue_job_reconnecting", enqueue),
        ):
            await queue_deleted_organization_cancel(MagicMock(), generate_id())

        enqueue.assert_not_awaited()

    async def test_a_queue_failure_is_left_to_the_reconcile_sweep(
        self, enable_billing: Callable[..., None]
    ) -> None:
        enable_billing()
        with (
            patch(f"{_MODULE}.get_billing_account", AsyncMock(return_value=_live())),
            patch(f"{_MODULE}.enqueue_job_reconnecting", AsyncMock(side_effect=OSError("down"))),
        ):
            await queue_deleted_organization_cancel(MagicMock(), generate_id())


class TestRestoredOrganizationCaps:
    async def test_billing_off_writes_no_caps(self) -> None:
        stage = AsyncMock()
        with patch(f"{_MODULE}.stage_billing_caps", stage):
            await stage_restored_organization_caps(MagicMock(), generate_id())

        stage.assert_not_awaited()

    @pytest.mark.parametrize(
        ("account", "source"),
        [
            (_account(), EntitlementSource.FREE),
            (_account(status=BillingStatus.CANCELED, plan=BillingPlan.TEAM), EntitlementSource.FREE),
            (_live(), EntitlementSource.SUBSCRIPTION),
        ],
        ids=["new_row", "canceled", "live"],
    )
    async def test_caps_follow_the_stored_billing_state(
        self,
        enable_billing: Callable[..., None],
        account: BillingAccount,
        source: EntitlementSource,
    ) -> None:
        enable_billing()
        session = MagicMock()
        org_id = generate_id()
        stage = AsyncMock()
        with (
            patch(f"{_MODULE}.stage_billing_account", AsyncMock(return_value=account)) as row,
            patch(f"{_MODULE}.stage_billing_caps", stage),
        ):
            await stage_restored_organization_caps(session, org_id)

        row.assert_awaited_once_with(session, org_id)
        stage.assert_awaited_once()
        staged_session, staged_account, entitlement = stage.await_args.args
        assert (staged_session, staged_account) == (session, account)
        assert entitlement.source is source
