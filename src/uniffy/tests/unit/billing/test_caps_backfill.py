"""The operator backfill finds organizations whose caps miss their plan and stages them audited."""

from collections.abc import Callable, Iterator
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from uniffy.core.audit.actions import Action
from uniffy.core.errors import ValidationError
from uniffy.core.models.billing import BillingAccount, BillingPlan, BillingStatus
from uniffy.core.types import generate_id
from uniffy.domains.billing.backfill import (
    _details,
    _drift,
    backfill_organization_caps,
    find_caps_drift,
)
from uniffy.domains.billing.catalog import GIB
from uniffy.domains.billing.entitlements import EntitlementSource
from uniffy.domains.billing.errors import BillingDisabledError
from uniffy.domains.billing.terms import TermsVersion, build_terms_book
from uniffy.scripts import billing_backfill
from uniffy.tests.unit.billing.fakes import terms_version

_MODULE = "uniffy.domains.billing.backfill"
_AUDIT_WRITER = "uniffy.domains.billing.audit.write_audit_event"
NOW = datetime(2026, 12, 11, tzinfo=UTC)
SHIPPED = build_terms_book(())


def _in_line_account(**fields: Any) -> BillingAccount:
    """A Free account that recorded the caps billing applied."""
    values: dict[str, Any] = {
        "organization_id": generate_id(),
        "applied_max_members": 5,
        "applied_storage_quota_bytes": 10 * GIB,
    }
    values.update(fields)
    return BillingAccount(**values)


def _row(**fields: Any) -> SimpleNamespace:
    """An organization already on Free caps unless a field says otherwise."""
    values: dict[str, Any] = {
        "id": generate_id(),
        "slug": "acme",
        "plan": "free",
        "max_members": 5,
        "BillingAccount": _in_line_account(),
        "org_quota_bytes": 10 * GIB,
        "enforce": True,
        "active_members": 3,
        "storage_used_bytes": GIB,
    }
    values.update(fields)
    return SimpleNamespace(**values)


def _session(row: SimpleNamespace | None, locked: bool = True) -> MagicMock:
    session = MagicMock()
    session.scalar = AsyncMock(return_value=row.id if locked and row is not None else None)
    session.execute = AsyncMock(return_value=MagicMock(one_or_none=lambda: row))
    session.commit = AsyncMock()
    session.rollback = AsyncMock()
    return session


class TestDrift:
    @pytest.mark.parametrize(
        "fields",
        [{}, {"org_quota_bytes": 2 * GIB}],
        ids=["free-caps", "admin-lowered-quota"],
    )
    def test_caps_within_the_plan_are_left_alone(self, fields: dict[str, Any]) -> None:
        assert _drift(_row(**fields), SHIPPED, NOW) is None

    @pytest.mark.parametrize(
        "fields",
        [
            {"plan": "enterprise"},
            {"max_members": None},
            {"max_members": 25},
            {"org_quota_bytes": None, "enforce": None},
            {"org_quota_bytes": 50 * GIB},
            {"enforce": False},
        ],
        ids=["plan", "uncapped", "cap", "no-quota-row", "quota-above-plan", "unenforced"],
    )
    def test_caps_off_the_plan_need_a_backfill(self, fields: dict[str, Any]) -> None:
        drift = _drift(_row(**fields), SHIPPED, NOW)

        assert drift is not None
        assert drift.entitlement.source is EntitlementSource.FREE
        assert (drift.entitlement.max_members, drift.entitlement.storage_quota_bytes) == (
            5,
            10 * GIB,
        )

    def test_an_active_comp_sets_the_target(self) -> None:
        comp = BillingAccount(
            organization_id=generate_id(),
            plan=BillingPlan.FREE,
            status=BillingStatus.NONE,
            comp_plan=BillingPlan.TEAM,
            comp_seats=20,
        )

        drift = _drift(_row(BillingAccount=comp), SHIPPED, NOW)

        assert drift is not None
        assert drift.entitlement.source is EntitlementSource.COMP
        assert (drift.entitlement.plan_id, drift.entitlement.max_members) == ("team", 20)

    def test_a_lowered_quota_stays_while_the_rest_of_the_caps_move(self) -> None:
        drift = _drift(
            _row(plan="enterprise", org_quota_bytes=2 * GIB, storage_used_bytes=0), SHIPPED, NOW
        )

        assert drift is not None
        assert drift.target_storage_quota_bytes == 2 * GIB
        assert _details(drift)["storage_quota_bytes"] == 2 * GIB
        # The dry run prints the quota that will apply, not the plan's cap.
        assert "storage_quota=2GiB->2GiB" in billing_backfill._describe(drift)

    @pytest.mark.parametrize(
        "fields",
        [{"org_quota_bytes": 50 * GIB}, {"enforce": False}, {"org_quota_bytes": None}],
        ids=["above-the-cap", "unenforced", "unlimited"],
    )
    def test_a_quota_outside_the_plan_moves_to_the_cap(self, fields: dict[str, Any]) -> None:
        drift = _drift(_row(**fields), SHIPPED, NOW)

        assert drift is not None
        assert drift.target_storage_quota_bytes == 10 * GIB

    def test_storage_over_a_kept_quota_is_flagged(self) -> None:
        drift = _drift(_row(plan="enterprise", org_quota_bytes=GIB // 2), SHIPPED, NOW)

        assert drift is not None
        assert drift.over_limit

    @pytest.mark.parametrize(
        "account",
        [None, BillingAccount(organization_id=generate_id())],
        ids=["no-billing-row", "applied-caps-unknown"],
    )
    def test_caps_in_place_without_a_record_still_need_a_backfill(
        self, account: BillingAccount | None
    ) -> None:
        drift = _drift(_row(BillingAccount=account), SHIPPED, NOW)

        assert drift is not None
        assert (drift.plan, drift.max_members) == ("free", 5)
        assert drift.target_storage_quota_bytes == 10 * GIB

    def test_with_a_record_a_quota_at_the_old_cap_follows_a_raise(self) -> None:
        # Billing applied 10 GiB; the Free terms now give 20, so the quota is not the admin's.
        book = build_terms_book([terms_version(BillingPlan.FREE, 2, storage_gib=20)])

        drift = _drift(_row(), book, NOW)

        assert drift is not None
        assert drift.target_storage_quota_bytes == 20 * GIB

    def test_with_a_record_a_quota_below_the_old_cap_stays(self) -> None:
        book = build_terms_book([terms_version(BillingPlan.FREE, 2, storage_gib=20)])

        drift = _drift(_row(org_quota_bytes=2 * GIB), book, NOW)

        assert drift is not None
        assert drift.target_storage_quota_bytes == 2 * GIB

    def test_members_past_the_new_cap_are_flagged(self) -> None:
        drift = _drift(_row(max_members=None, active_members=25), SHIPPED, NOW)

        assert drift is not None
        assert drift.over_limit


class TestBillingOff:
    async def test_listing_refuses_before_the_database(self) -> None:
        session = _session(None)

        with pytest.raises(BillingDisabledError):
            await find_caps_drift(session)

        session.execute.assert_not_awaited()

    async def test_applying_refuses_before_the_database(self) -> None:
        session = _session(_row(plan="enterprise"))

        with pytest.raises(BillingDisabledError):
            await backfill_organization_caps(
                session, generate_id(), operator="ops", reason="billing launch"
            )

        session.scalar.assert_not_awaited()

    def test_the_script_exits_without_opening_the_database(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr("sys.argv", ["billing_backfill"])
        init = AsyncMock()
        with (
            patch.object(billing_backfill, "load_dotenv"),
            patch.object(billing_backfill, "init_db", init),
        ):
            assert billing_backfill.main() == 2

        init.assert_not_awaited()


class TestApply:
    @pytest.fixture(autouse=True)
    def billing(self, enable_billing: Callable[..., None]) -> None:
        enable_billing()

    @pytest.fixture
    def account(self) -> Iterator[BillingAccount]:
        account = BillingAccount(organization_id=generate_id())
        with patch(f"{_MODULE}.stage_billing_account", AsyncMock(return_value=account)):
            yield account

    async def test_stages_caps_and_writes_the_tenant_and_platform_rows(
        self, account: BillingAccount
    ) -> None:
        row = _row(plan="enterprise", max_members=None, org_quota_bytes=None, enforce=None)
        session = _session(row)
        stage = AsyncMock()
        audit = AsyncMock()
        with (
            patch(f"{_MODULE}.stage_billing_caps", stage),
            patch(_AUDIT_WRITER, audit),
        ):
            drift = await backfill_organization_caps(
                session, row.id, operator="ops@uniffy.io", reason="billing launch"
            )

        assert drift is not None
        stage.assert_awaited_once_with(session, account, drift.entitlement)
        tenant, platform = (call.kwargs for call in audit.await_args_list)
        assert (tenant["action"], tenant["organization_id"]) == (
            Action.BILLING_CAPS_BACKFILLED,
            row.id,
        )
        assert (platform["action"], platform["organization_id"]) == (
            Action.SYSTEM_BILLING_CAPS_BACKFILLED,
            None,
        )
        # The operator's note reaches the platform feed only.
        assert "reason" not in tenant["details"] and "operator" not in tenant["details"]
        assert platform["details"] == {
            **tenant["details"],
            "operator": "ops@uniffy.io",
            "reason": "billing launch",
        }
        assert tenant["details"]["previous_plan"] == "enterprise"
        session.commit.assert_awaited_once()

    async def test_a_missing_pin_is_recorded_as_the_current_terms(
        self, account: BillingAccount, stored_terms: list[TermsVersion]
    ) -> None:
        free = terms_version(BillingPlan.FREE, 1)
        stored_terms.append(free)
        row = _row(BillingAccount=None)
        with (
            patch(f"{_MODULE}.stage_billing_caps", AsyncMock()),
            patch(_AUDIT_WRITER, AsyncMock()),
        ):
            await backfill_organization_caps(_session(row), row.id, operator="ops", reason="launch")

        assert account.terms_id == free.id

    @pytest.mark.parametrize(
        ("row", "locked"),
        [(_row(plan="enterprise"), False), (_row(), True)],
        ids=["deleted-meanwhile", "in-line-meanwhile"],
    )
    async def test_nothing_is_written_when_the_drift_is_gone(
        self, row: SimpleNamespace, locked: bool
    ) -> None:
        session = _session(row, locked=locked)
        stage = AsyncMock()
        with (
            patch(f"{_MODULE}.stage_billing_account", AsyncMock(return_value=row.BillingAccount)),
            patch(f"{_MODULE}.stage_billing_caps", stage),
        ):
            assert (
                await backfill_organization_caps(session, row.id, operator="ops", reason="launch")
                is None
            )

        stage.assert_not_awaited()
        session.commit.assert_not_awaited()

    @pytest.mark.parametrize("field", ["operator", "reason"])
    async def test_the_audit_note_is_required(self, field: str) -> None:
        session = _session(_row(plan="enterprise"))
        notes = {"operator": "ops", "reason": "launch", field: "  "}

        with pytest.raises(ValidationError):
            await backfill_organization_caps(session, generate_id(), **notes)

        session.scalar.assert_not_awaited()

    async def test_a_failed_write_rolls_back(self, account: BillingAccount) -> None:
        row = _row(plan="enterprise")
        session = _session(row)
        with (
            patch(f"{_MODULE}.stage_billing_caps", AsyncMock()),
            patch(_AUDIT_WRITER, AsyncMock(side_effect=RuntimeError("down"))),
            pytest.raises(RuntimeError),
        ):
            await backfill_organization_caps(session, row.id, operator="ops", reason="launch")

        session.rollback.assert_awaited_once()
        session.commit.assert_not_awaited()
