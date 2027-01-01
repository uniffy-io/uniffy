"""Account deletion grace period: the deployment, environment and default tiers."""

from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from uniffy.core.config import account_deletion
from uniffy.core.config.account_deletion import (
    ACCOUNT_DELETION_GRACE_KEY,
    DEFAULT_ACCOUNT_DELETION_GRACE_DAYS,
    MAX_ACCOUNT_DELETION_GRACE_DAYS,
    resolve_account_deletion_grace,
)
from uniffy.core.config.source import SettingSource
from uniffy.core.models.settings.deployment_setting import DeploymentSetting

_SETTINGS = "uniffy.core.config.account_deletion.DeploymentSettingsOperations"
_ENV = "UNIFFY_ACCOUNT_DELETION_GRACE_DAYS"


def _settings(row_value: object | None = None, *, is_secret: bool = False) -> MagicMock:
    rows = {}
    if row_value is not None:
        rows[ACCOUNT_DELETION_GRACE_KEY] = DeploymentSetting(
            namespace="system",
            key=ACCOUNT_DELETION_GRACE_KEY,
            value=row_value,
            is_secret=is_secret,
        )
    settings = MagicMock()
    settings.get_namespace = AsyncMock(return_value=rows)
    return settings


@pytest.fixture(autouse=True)
def _clean(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(_ENV, raising=False)
    account_deletion._warned_values.clear()


async def _resolve(row_value: object | None = None, *, is_secret: bool = False):
    with patch(_SETTINGS, return_value=_settings(row_value, is_secret=is_secret)):
        return await resolve_account_deletion_grace(MagicMock())


async def test_default_applies_when_nothing_is_set() -> None:
    grace = await _resolve()

    assert grace.days == DEFAULT_ACCOUNT_DELETION_GRACE_DAYS
    assert grace.source is SettingSource.DEFAULT


async def test_environment_overrides_the_default(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(_ENV, "7")

    grace = await _resolve()

    assert (grace.days, grace.source) == (7, SettingSource.ENV)


async def test_deployment_row_overrides_the_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(_ENV, "7")

    grace = await _resolve(21)

    assert (grace.days, grace.source) == (21, SettingSource.DEPLOYMENT)


async def test_zero_means_no_grace_period() -> None:
    grace = await _resolve(0)

    assert (grace.days, grace.source) == (0, SettingSource.DEPLOYMENT)


@pytest.mark.parametrize("bad_row", [-1, MAX_ACCOUNT_DELETION_GRACE_DAYS + 1, "soon", True, 3.5])
async def test_invalid_row_falls_through_to_the_environment(
    monkeypatch: pytest.MonkeyPatch, bad_row: object
) -> None:
    monkeypatch.setenv(_ENV, "10")

    grace = await _resolve(bad_row)

    assert (grace.days, grace.source) == (10, SettingSource.ENV)


@pytest.mark.parametrize("bad_env", ["-3", "31", "two weeks", "1.5"])
async def test_invalid_environment_value_falls_through_to_the_default(
    monkeypatch: pytest.MonkeyPatch, bad_env: str
) -> None:
    monkeypatch.setenv(_ENV, bad_env)

    grace = await _resolve()

    assert (grace.days, grace.source) == (
        DEFAULT_ACCOUNT_DELETION_GRACE_DAYS,
        SettingSource.DEFAULT,
    )


async def test_secret_row_is_ignored() -> None:
    grace = await _resolve(5, is_secret=True)

    assert grace.source is SettingSource.DEFAULT
