"""Operator comps and special terms refuse without billing, without a system admin, and on an
input they cannot grant.
"""

from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from uniffy.core.errors import PermissionDeniedError, ValidationError
from uniffy.core.models.billing import BillingAccount, BillingPlan
from uniffy.core.types import generate_id
from uniffy.domains.billing.catalog import MAX_SEATS
from uniffy.domains.billing.errors import BillingDisabledError, BillingSeatsOutOfRangeError
from uniffy.domains.billing.platform.operations import PlatformBillingOperations
from uniffy.domains.billing.special import (
    MAX_EXTRA_MEMBERS,
    MAX_EXTRA_STORAGE_GIB,
    special_terms_input,
    validate_special_terms,
)

_MODULE = "uniffy.domains.billing.platform.operations"
ADMIN_ID = generate_id()
ORG_ID = generate_id()


def _session() -> MagicMock:
    session = MagicMock()
    session.execute = AsyncMock()
    session.scalar = AsyncMock()
    session.commit = AsyncMock()
    session.rollback = AsyncMock()
    return session


@pytest.fixture
def operator(enable_billing: Callable[..., None]) -> Iterator[AsyncMock]:
    enable_billing()
    with patch(f"{_MODULE}.require_system_admin", AsyncMock()) as gate:
        yield gate


@pytest.fixture
def live_account() -> Iterator[BillingAccount]:
    account = BillingAccount(organization_id=ORG_ID)
    with (
        patch.object(PlatformBillingOperations, "require_live_organization", AsyncMock()),
        patch(f"{_MODULE}.stage_billing_account", AsyncMock(return_value=account)),
    ):
        yield account


class TestRefusals:
    @pytest.mark.parametrize(
        "action",
        [
            lambda ops: ops.list_accounts(
                actor_user_id=ADMIN_ID, search="", over_limit=False, page_size=0, cursor=None
            ),
            lambda ops: ops.set_comp(
                actor_user_id=ADMIN_ID,
                organization_id=ORG_ID,
                plan=BillingPlan.TEAM,
                seats=3,
                until=None,
                reason="design partner",
            ),
            lambda ops: ops.clear_comp(
                actor_user_id=ADMIN_ID, organization_id=ORG_ID, reason="ended"
            ),
        ],
    )
    async def test_billing_off_refuses_before_the_database(self, action) -> None:
        session = _session()

        with pytest.raises(BillingDisabledError):
            await action(PlatformBillingOperations(session))

        session.execute.assert_not_awaited()
        session.scalar.assert_not_awaited()

    async def test_a_tenant_admin_is_not_an_operator(
        self, enable_billing: Callable[..., None]
    ) -> None:
        enable_billing()
        gate = AsyncMock(side_effect=PermissionDeniedError("Requires system admin privileges"))
        session = _session()
        with (
            patch(f"{_MODULE}.require_system_admin", gate),
            pytest.raises(PermissionDeniedError),
        ):
            await PlatformBillingOperations(session).clear_comp(
                actor_user_id=ADMIN_ID, organization_id=ORG_ID, reason="ended"
            )

        session.commit.assert_not_awaited()

    @pytest.mark.parametrize(
        ("plan", "seats", "until", "reason", "error"),
        [
            (BillingPlan.TEAM, 3, None, "   ", ValidationError),
            (BillingPlan.TEAM, 3, None, "x" * 501, ValidationError),
            (None, 3, None, "partner", ValidationError),
            (BillingPlan.FREE, 3, None, "partner", ValidationError),
            (
                BillingPlan.TEAM,
                3,
                datetime.now(UTC) - timedelta(minutes=1),
                "partner",
                ValidationError,
            ),
        ],
    )
    async def test_set_comp_refuses_what_it_cannot_grant(
        self,
        operator: AsyncMock,
        plan: BillingPlan | None,
        seats: int,
        until: datetime | None,
        reason: str,
        error: type[Exception],
    ) -> None:
        session = _session()

        with pytest.raises(error):
            await PlatformBillingOperations(session).set_comp(
                actor_user_id=ADMIN_ID,
                organization_id=ORG_ID,
                plan=plan,
                seats=seats,
                until=until,
                reason=reason,
            )

        operator.assert_awaited_once()
        session.execute.assert_not_awaited()
        session.commit.assert_not_awaited()

    @pytest.mark.parametrize("seats", [0, 4, 51])
    async def test_set_comp_refuses_seats_outside_the_organization_range(
        self, operator: AsyncMock, live_account: BillingAccount, seats: int
    ) -> None:
        session = _session()

        with pytest.raises(BillingSeatsOutOfRangeError):
            await PlatformBillingOperations(session).set_comp(
                actor_user_id=ADMIN_ID,
                organization_id=ORG_ID,
                plan=BillingPlan.TEAM,
                seats=seats,
                until=None,
                reason="partner",
            )

        session.rollback.assert_awaited_once()
        session.commit.assert_not_awaited()
        assert live_account.comp_plan is None


class TestSpecialTerms:
    @pytest.mark.parametrize(
        "terms",
        [
            {},
            {"extra_members": -1},
            {"extra_storage_gib": -5},
            {"min_seats": 0, "max_seats": 10},
            {"min_seats": 12, "max_seats": 10},
            {"min_seats": 2},
            {"max_seats": 20},
            {"extra_members": 5, "until": datetime.now(UTC) - timedelta(minutes=1)},
        ],
        ids=[
            "nothing",
            "negative-members",
            "negative-storage",
            "zero-min",
            "min-above-max",
            "min-alone",
            "max-alone",
            "past",
        ],
    )
    async def test_set_refuses_terms_it_cannot_grant_before_the_database(
        self, operator: AsyncMock, terms: dict[str, object]
    ) -> None:
        session = _session()

        with pytest.raises(ValidationError):
            await PlatformBillingOperations(session).set_special_terms(
                actor_user_id=ADMIN_ID,
                organization_id=ORG_ID,
                reason="pilot",
                **_special(**terms),
            )

        operator.assert_awaited_once()
        session.execute.assert_not_awaited()
        session.commit.assert_not_awaited()

    @pytest.mark.parametrize(
        ("terms", "field", "message"),
        [
            (
                {"extra_members": 100_001},
                "extra_members",
                "Extra members can be at most 100,000.",
            ),
            (
                {"extra_storage_gib": 1_048_577},
                "extra_storage_gib",
                "Extra storage can be at most 1,048,576 GiB.",
            ),
            (
                {"min_seats": 5, "max_seats": 100_001},
                "max_seats",
                "The maximum can be at most 100,000 seats.",
            ),
            (
                {"min_seats": 12, "max_seats": 10},
                "min_seats",
                "The minimum cannot be above the maximum.",
            ),
            ({}, "special_terms", "Set extra members, extra storage or a seat range."),
        ],
        ids=["members", "storage", "max-seats", "min-above-max", "nothing"],
    )
    async def test_a_refusal_names_the_field_in_plain_words(
        self, operator: AsyncMock, terms: dict[str, object], field: str, message: str
    ) -> None:
        with pytest.raises(ValidationError) as refused:
            await PlatformBillingOperations(_session()).set_special_terms(
                actor_user_id=ADMIN_ID,
                organization_id=ORG_ID,
                reason="pilot",
                **_special(**terms),
            )

        assert (refused.value.field, refused.value.message) == (field, message)

    async def test_terms_at_every_ceiling_pass_validation(self, operator: AsyncMock) -> None:
        terms = special_terms_input(
            extra_members=MAX_EXTRA_MEMBERS,
            extra_storage_gib=MAX_EXTRA_STORAGE_GIB,
            min_seats=1,
            max_seats=MAX_SEATS,
            until=None,
        )

        validate_special_terms(terms, datetime.now(UTC))

    async def test_billing_off_refuses_set_and_clear(self) -> None:
        session = _session()
        operations = PlatformBillingOperations(session)

        with pytest.raises(BillingDisabledError):
            await operations.set_special_terms(
                actor_user_id=ADMIN_ID,
                organization_id=ORG_ID,
                reason="pilot",
                **_special(extra_members=5),
            )
        with pytest.raises(BillingDisabledError):
            await operations.clear_special_terms(
                actor_user_id=ADMIN_ID, organization_id=ORG_ID, reason="ended"
            )

        session.execute.assert_not_awaited()


def _special(**terms: Any) -> dict[str, Any]:
    return {
        "extra_members": None,
        "extra_storage_gib": None,
        "min_seats": None,
        "max_seats": None,
        "until": None,
        **terms,
    }
