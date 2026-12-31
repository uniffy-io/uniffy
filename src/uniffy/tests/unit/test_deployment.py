"""The order in which `migrate` prepares a deployment, and the login it uses."""

from collections.abc import Iterator
from contextlib import asynccontextmanager
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from uniffy.core.crypto import MasterKeyMissingError
from uniffy.infrastructure.database.session import get_database_url
from uniffy.oneshot import deployment

STEPS = [
    "run_migrations",
    "init_db",
    "search.prepare",
    "storage.prepare",
    "search.startup",
    "sync_bundled_skills",
    "sync_bundled_rules",
    "ensure_plan_terms",
    "bootstrap_deployment",
    "deployment_key",
    "search.shutdown",
    "storage.shutdown",
    "close_db",
]


@pytest.fixture
def steps(monkeypatch: pytest.MonkeyPatch) -> Iterator[list[tuple[str, str]]]:
    """Every step with the login a connection opened during it would use."""
    monkeypatch.setenv("UNIFFY_POSTGRES_USER", "app")
    monkeypatch.setenv("UNIFFY_POSTGRES_MIGRATION_USER", "owner")
    done: list[tuple[str, str]] = []

    def step(name: str) -> AsyncMock:
        async def record(*args: object, **options: object) -> None:
            login = get_database_url().removeprefix("postgresql+asyncpg://").partition(":")[0]
            done.append((name, login))

        return AsyncMock(side_effect=record)

    @asynccontextmanager
    async def unlocked(*args: object):
        yield

    @asynccontextmanager
    async def session():
        yield MagicMock()

    for name in (
        "run_migrations",
        "init_db",
        "close_db",
        "sync_bundled_skills",
        "sync_bundled_rules",
        "ensure_plan_terms",
        "bootstrap_deployment",
    ):
        monkeypatch.setattr(deployment, name, step(name))
    for owner, factory in (("search", "WorkspaceSearch"), ("storage", "S3Storage")):
        store = MagicMock()
        for action in ("prepare", "startup", "shutdown"):
            setattr(store, action, step(f"{owner}.{action}"))
        monkeypatch.setattr(deployment, factory, MagicMock(return_value=store))
    cipher = MagicMock(return_value=MagicMock(provision_if_missing=step("deployment_key")))
    monkeypatch.setattr(deployment, "DeploymentCipher", cipher)
    monkeypatch.setattr(deployment, "startup_advisory_lock", unlocked)
    monkeypatch.setattr(deployment, "open_session", session)
    monkeypatch.setattr(deployment, "get_master_cipher", MagicMock())
    yield done


async def test_every_step_runs_in_order_as_the_owner(steps: list[tuple[str, str]]) -> None:
    await deployment.prepare_deployment()

    assert steps == [(name, "owner") for name in STEPS]
    assert get_database_url().startswith("postgresql+asyncpg://app:")


async def test_a_failed_step_leaves_no_deployment_key(steps: list[tuple[str, str]]) -> None:
    with (
        patch.object(deployment, "bootstrap_deployment", AsyncMock(side_effect=RuntimeError)),
        pytest.raises(RuntimeError),
    ):
        await deployment.prepare_deployment()

    done = [name for name, _ in steps]
    assert "deployment_key" not in done
    assert done[-1] == "close_db"


async def test_a_missing_master_key_stops_before_the_first_change(
    steps: list[tuple[str, str]],
) -> None:
    with (
        patch.object(deployment, "get_master_cipher", side_effect=MasterKeyMissingError("unset")),
        pytest.raises(MasterKeyMissingError),
    ):
        await deployment.prepare_deployment()

    assert steps == []
