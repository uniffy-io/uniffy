"""The operator setting for the account deletion grace period: write, audit, bounds and wire."""

from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from connectrpc.code import Code
from connectrpc.errors import ConnectError
from uniffy_proto.superadmin.v1.system_config_pb import SetAccountDeletionGraceDaysRequest

from uniffy.core.audit.actions import Action
from uniffy.core.config.account_deletion import AccountDeletionGrace
from uniffy.core.config.source import SettingSource
from uniffy.core.errors import PermissionDeniedError, ValidationError
from uniffy.core.models.audit.event import AuditEvent, AuditResourceType
from uniffy.core.types import generate_id
from uniffy.domains.platform.config.converters import config_to_proto
from uniffy.domains.platform.config.handlers import SystemConfigHandlers
from uniffy.domains.platform.config.operations import SystemConfigOperations
from uniffy.domains.users.operations import UserOperations
from uniffy.tests.unit.platform.conftest import DeploymentSettingsStore


_BUILT_IN_DEFAULT_DAYS = 14


def _session() -> MagicMock:
    session = MagicMock()
    session.commit = AsyncMock()
    return session


def _audit_rows(session: MagicMock) -> list[AuditEvent]:
    return [
        call.args[0]
        for call in session.add.call_args_list
        if call.args and isinstance(call.args[0], AuditEvent)
    ]


class TestSetAccountDeletionGraceDays:
    async def test_writes_the_row_and_the_audit_row_then_commits(
        self, store: DeploymentSettingsStore
    ) -> None:
        session = _session()
        operator_id = generate_id()

        state = await SystemConfigOperations(session).set_account_deletion_grace_days(
            user_id=operator_id, days=7
        )

        row = store.rows["system", "account_deletion_grace_days"]
        assert row.value == 7
        assert row.is_secret is False
        assert row.updated_by_user_id == operator_id
        (audit,) = _audit_rows(session)
        assert audit.action == Action.SYSTEM_ACCOUNT_DELETION_GRACE_CHANGED
        assert audit.resource_type == AuditResourceType.SYSTEM_FLAG
        assert audit.organization_id is None
        assert audit.actor_user_id == operator_id
        assert audit.details == {
            "key": "account_deletion_grace_days",
            "days": 7,
            "previous_days": 14,
            "previous_source": "default",
        }
        session.commit.assert_awaited_once()
        assert state.account_deletion_grace == AccountDeletionGrace(
            days=7, source=SettingSource.DEPLOYMENT
        )

    async def test_zero_days_is_a_real_setting(self, store: DeploymentSettingsStore) -> None:
        state = await SystemConfigOperations(_session()).set_account_deletion_grace_days(
            user_id=generate_id(), days=0
        )

        assert state.account_deletion_grace == AccountDeletionGrace(
            days=0, source=SettingSource.DEPLOYMENT
        )

    @pytest.mark.parametrize("days", [-1, 31, 365])
    async def test_out_of_range_is_refused_before_any_write(
        self, days: int, store: DeploymentSettingsStore
    ) -> None:
        session = _session()

        with pytest.raises(ValidationError):
            await SystemConfigOperations(session).set_account_deletion_grace_days(
                user_id=generate_id(), days=days
            )

        assert store.rows == {}
        assert _audit_rows(session) == []
        session.commit.assert_not_awaited()

    async def test_non_operator_is_refused_before_any_write(
        self, store: DeploymentSettingsStore
    ) -> None:
        session = _session()

        with (
            patch.object(
                UserOperations,
                "require_system_admin",
                AsyncMock(side_effect=PermissionDeniedError("System admin required")),
            ),
            pytest.raises(PermissionDeniedError),
        ):
            await SystemConfigOperations(session).set_account_deletion_grace_days(
                user_id=generate_id(), days=7
            )

        assert store.rows == {}
        session.commit.assert_not_awaited()

    async def test_environment_default_shows_until_the_operator_edits(
        self, store: DeploymentSettingsStore, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setenv("UNIFFY_ACCOUNT_DELETION_GRACE_DAYS", "3")
        ops = SystemConfigOperations(_session())

        before = await ops.get_state(user_id=generate_id())
        after = await ops.set_account_deletion_grace_days(user_id=generate_id(), days=21)

        assert before.account_deletion_grace == AccountDeletionGrace(
            days=3, source=SettingSource.ENV
        )
        assert after.account_deletion_grace == AccountDeletionGrace(
            days=21, source=SettingSource.DEPLOYMENT
        )

    async def test_config_carries_the_days_and_their_source(
        self, store: DeploymentSettingsStore
    ) -> None:
        state = await SystemConfigOperations(_session()).set_account_deletion_grace_days(
            user_id=generate_id(), days=30
        )

        msg = config_to_proto(state)

        assert msg.account_deletion_grace is not None
        assert msg.account_deletion_grace.days == 30
        assert msg.account_deletion_grace.source == SettingSource.DEPLOYMENT.value
        assert msg.account_deletion_grace.server_default_days == _BUILT_IN_DEFAULT_DAYS


class TestResetAccountDeletionGraceDays:
    async def test_the_environment_setting_applies_again_and_the_change_is_audited(
        self, store: DeploymentSettingsStore, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setenv("UNIFFY_ACCOUNT_DELETION_GRACE_DAYS", "3")
        actor = generate_id()
        await SystemConfigOperations(_session()).set_account_deletion_grace_days(
            user_id=actor, days=21
        )
        session = _session()

        state = await SystemConfigOperations(session).reset_account_deletion_grace_days(
            user_id=actor
        )

        assert store.rows == {}
        assert state.account_deletion_grace == AccountDeletionGrace(days=3, source=SettingSource.ENV)
        (audit,) = _audit_rows(session)
        assert audit.action == Action.SYSTEM_ACCOUNT_DELETION_GRACE_CHANGED
        assert audit.actor_user_id == actor
        assert audit.details == {
            "key": "account_deletion_grace_days",
            "days": 3,
            "source": SettingSource.ENV.value,
            "previous_days": 21,
            "previous_source": SettingSource.DEPLOYMENT.value,
        }
        session.commit.assert_awaited_once()

    async def test_the_built_in_default_applies_without_an_environment_setting(
        self, store: DeploymentSettingsStore
    ) -> None:
        ops = SystemConfigOperations(_session())
        await ops.set_account_deletion_grace_days(user_id=generate_id(), days=0)

        state = await ops.reset_account_deletion_grace_days(user_id=generate_id())

        assert state.account_deletion_grace == AccountDeletionGrace(
            days=_BUILT_IN_DEFAULT_DAYS, source=SettingSource.DEFAULT
        )

    async def test_nothing_is_audited_when_there_was_no_value_to_drop(
        self, store: DeploymentSettingsStore
    ) -> None:
        session = _session()

        await SystemConfigOperations(session).reset_account_deletion_grace_days(
            user_id=generate_id()
        )

        assert _audit_rows(session) == []

    async def test_the_operators_value_does_not_hide_what_the_server_would_use(
        self, store: DeploymentSettingsStore, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setenv("UNIFFY_ACCOUNT_DELETION_GRACE_DAYS", "3")

        state = await SystemConfigOperations(_session()).set_account_deletion_grace_days(
            user_id=generate_id(), days=21
        )

        setting = config_to_proto(state).account_deletion_grace
        assert setting is not None
        assert (setting.days, setting.server_default_days) == (21, 3)

    async def test_non_operator_is_refused_before_any_write(
        self, store: DeploymentSettingsStore
    ) -> None:
        await SystemConfigOperations(_session()).set_account_deletion_grace_days(
            user_id=generate_id(), days=7
        )
        session = _session()

        with (
            patch.object(
                UserOperations,
                "require_system_admin",
                AsyncMock(side_effect=PermissionDeniedError("System admin required")),
            ),
            pytest.raises(PermissionDeniedError),
        ):
            await SystemConfigOperations(session).reset_account_deletion_grace_days(
                user_id=generate_id()
            )

        assert len(store.rows) == 1
        session.commit.assert_not_awaited()


class TestSetAccountDeletionGraceDaysHandler:
    @pytest.mark.parametrize(
        "request_message",
        [
            SetAccountDeletionGraceDaysRequest(),
            SetAccountDeletionGraceDaysRequest(days=7, use_server_default=True),
        ],
        ids=["neither", "both"],
    )
    async def test_a_request_naming_neither_or_both_is_refused(
        self, request_message: SetAccountDeletionGraceDaysRequest, store: DeploymentSettingsStore
    ) -> None:
        with (
            patch("uniffy.domains.platform.config.handlers.current_user_id", generate_id),
            pytest.raises(ConnectError) as refused,
        ):
            await SystemConfigHandlers(MagicMock()).set_account_deletion_grace_days(
                request_message, MagicMock()
            )

        assert refused.value.code is Code.INVALID_ARGUMENT
        assert store.rows == {}
