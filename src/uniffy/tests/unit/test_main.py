"""The command line of ``python -m uniffy``."""

import subprocess
import sys
from collections.abc import Iterator
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from click.testing import CliRunner, Result

from uniffy.cli import start as start_commands
from uniffy.cli.root import root
from uniffy.core.jobs import QueueName
from uniffy.infrastructure.database.schema import SchemaNotReadyError
from uniffy.oneshot.mfa import UnknownUserError

USAGE_ERROR = 2
RESET = ["mfa", "reset", "--user-email", "ada@example.com", "--reason", "lost phone"]


def run(*args: str, stdin: str | None = None) -> Result:
    return CliRunner().invoke(root, args, input=stdin)


@pytest.fixture
def metrics_directory() -> Iterator[MagicMock]:
    with patch.object(start_commands, "bootstrap_multiproc_metrics") as prepared:
        yield prepared


@pytest.fixture
def unchanged_logging() -> Iterator[None]:
    with patch("uniffy.infrastructure.observability.logger.configure_logging"):
        yield


def test_start_backend_serves_the_application_factory(metrics_directory: MagicMock) -> None:
    with patch("uniffy.transport.server.backend_server") as server:
        result = run("start", "backend")

    assert result.exit_code == 0, result.output
    metrics_directory.assert_called_once_with("backend")
    server.assert_called_once_with("uniffy.factory:create_app")
    server.return_value.serve.assert_called_once_with()


@pytest.mark.parametrize(
    ("name", "queue", "variable", "default_port"),
    [
        ("worker-core", QueueName.CORE, "UNIFFY_WORKER_CORE_METRICS_PORT", 9091),
        ("worker-egress", QueueName.EGRESS, "UNIFFY_WORKER_EGRESS_METRICS_PORT", 9092),
        ("worker-media", QueueName.MEDIA, "UNIFFY_WORKER_MEDIA_METRICS_PORT", 9093),
    ],
)
@pytest.mark.parametrize("port", [None, 9100])
def test_start_runs_the_fleet_of_each_worker(
    metrics_directory: MagicMock,
    monkeypatch: pytest.MonkeyPatch,
    name: str,
    queue: QueueName,
    variable: str,
    default_port: int,
    port: int | None,
) -> None:
    monkeypatch.delenv(variable, raising=False)
    if port is not None:
        monkeypatch.setenv(variable, str(port))

    with patch("uniffy.workers.runner.run_worker_with_restart") as run_worker:
        result = run("start", name)

    assert result.exit_code == 0, result.output
    metrics_directory.assert_called_once_with(name)
    (settings,), options = run_worker.call_args
    assert settings.queue_name == queue.valkey_name
    assert options == {
        "app_name": f"uniffy-{name}",
        "metrics_port": port or default_port,
        "queue": queue,
    }


@pytest.mark.usefixtures("unchanged_logging")
def test_migrate_prepares_the_deployment() -> None:
    with patch("uniffy.oneshot.deployment.prepare_deployment", AsyncMock()) as prepare:
        result = run("migrate")

    assert result.exit_code == 0, result.output
    prepare.assert_awaited_once_with()


@pytest.mark.usefixtures("unchanged_logging")
@pytest.mark.parametrize(("args", "seconds"), [([], 0), (["--wait", "600"], 600)])
def test_check_schema_waits_as_long_as_asked(args: list[str], seconds: int) -> None:
    with patch("uniffy.infrastructure.database.schema.wait_for_schema", AsyncMock()) as wait:
        result = run("check-schema", *args)

    assert result.exit_code == 0, result.output
    wait.assert_awaited_once_with(seconds)


@pytest.mark.usefixtures("unchanged_logging")
def test_check_schema_exits_one_with_the_reason() -> None:
    reason = SchemaNotReadyError("Run `python -m uniffy migrate`.")
    with patch(
        "uniffy.infrastructure.database.schema.wait_for_schema", AsyncMock(side_effect=reason)
    ):
        result = run("check-schema")

    assert result.exit_code == 1
    assert result.stderr == "Run `python -m uniffy migrate`.\n"


@pytest.mark.parametrize("status", [0, 1])
def test_realtime_checkpoint_exits_with_its_status(status: int) -> None:
    with (
        patch("uniffy.oneshot.checkpoint.run_checkpoint", AsyncMock(return_value=status)) as save,
        patch("loguru.logger.remove"),
        patch("loguru.logger.add"),
    ):
        result = run("realtime", "checkpoint")

    assert result.exit_code == status
    save.assert_awaited_once_with()


class TestMfaReset:
    @pytest.fixture(autouse=True)
    def enabled(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setenv("UNIFFY_BREAK_GLASS_ENABLED", "1")
        monkeypatch.delenv("UNIFFY_BREAK_GLASS_OPERATOR", raising=False)

    @pytest.fixture(autouse=True)
    def reset(self) -> Iterator[AsyncMock]:
        with patch("uniffy.oneshot.mfa.reset_mfa", AsyncMock()) as reset:
            yield reset

    @pytest.mark.parametrize("gate", [None, "", "0", "true"])
    def test_a_closed_gate_refuses(
        self, monkeypatch: pytest.MonkeyPatch, reset: AsyncMock, gate: str | None
    ) -> None:
        if gate is None:
            monkeypatch.delenv("UNIFFY_BREAK_GLASS_ENABLED")
        else:
            monkeypatch.setenv("UNIFFY_BREAK_GLASS_ENABLED", gate)

        result = run(*RESET, "--operator", "grace", "--yes")

        assert result.exit_code == 2
        assert "UNIFFY_BREAK_GLASS_ENABLED=1" in result.stderr
        reset.assert_not_awaited()

    @pytest.mark.parametrize("args", [[], ["--operator", "  "]], ids=["absent", "blank"])
    def test_an_anonymous_reset_is_refused(self, reset: AsyncMock, args: list[str]) -> None:
        result = run(*RESET, *args, "--yes")

        assert result.exit_code == 2
        assert "--operator is required" in result.stderr
        reset.assert_not_awaited()

    @pytest.mark.parametrize(
        ("args", "operator"), [([], "ticket-7"), (["--operator", " grace "], "grace")]
    )
    def test_the_operator_comes_from_the_option_or_the_environment(
        self, monkeypatch: pytest.MonkeyPatch, reset: AsyncMock, args: list[str], operator: str
    ) -> None:
        monkeypatch.setenv("UNIFFY_BREAK_GLASS_OPERATOR", "ticket-7")

        result = run(*RESET, *args, "--yes")

        assert result.exit_code == 0, result.output
        reset.assert_awaited_once_with("ada@example.com", "lost phone", operator=operator)

    @pytest.mark.parametrize("answer", ["y\n", "YES\n"])
    def test_a_confirmed_reset_runs(self, reset: AsyncMock, answer: str) -> None:
        result = run(*RESET, "--operator", "grace", stdin=answer)

        assert result.exit_code == 0, result.output
        assert "Continue? [y/N]" in result.output
        reset.assert_awaited_once()

    @pytest.mark.parametrize("answer", ["n\n", "\n", "maybe\n", ""])
    def test_any_other_answer_aborts(self, reset: AsyncMock, answer: str) -> None:
        result = run(*RESET, "--operator", "grace", stdin=answer)

        assert result.exit_code == 1
        reset.assert_not_awaited()

    def test_an_unknown_account_has_its_own_exit_code(self, reset: AsyncMock) -> None:
        reset.side_effect = UnknownUserError("No user with email 'ada@example.com'")

        result = run(*RESET, "--operator", "grace", "--yes")

        assert result.exit_code == 3
        assert "No user with email" in result.stderr


@pytest.mark.parametrize(
    "args",
    [
        [],
        ["start"],
        ["start", "backend"],
        ["start", "worker-core"],
        ["start", "worker-egress"],
        ["start", "worker-media"],
        ["migrate"],
        ["check-schema"],
        ["realtime"],
        ["realtime", "checkpoint"],
        ["mfa"],
        ["mfa", "reset"],
    ],
    ids=lambda args: " ".join(args) or "root",
)
def test_every_command_has_help(args: list[str]) -> None:
    result = run(*args, "--help")

    assert result.exit_code == 0
    assert result.output.startswith("Usage: ")


@pytest.mark.parametrize(
    "args",
    [
        [],
        ["start"],
        ["--backend"],
        ["--worker-core"],
        ["--worker-egress"],
        ["--worker-media"],
        ["--realtime-checkpoint-now"],
        ["--mfa-reset"],
        ["start", "backend", "worker-core"],
        ["check-schema", "--wait", "-1"],
        ["check-schema", "--wait", "soon"],
        ["mfa", "reset"],
    ],
    ids=lambda args: " ".join(args) or "nothing",
)
def test_unknown_input_is_a_usage_error(args: list[str]) -> None:
    assert run(*args).exit_code == USAGE_ERROR


def test_the_entrypoint_loads_no_process_code() -> None:
    """`prometheus_client` picks its storage at its first import, so `start` has to come first."""
    script = (
        "import sys, uniffy.main\n"
        "heavy = {'prometheus_client', 'sqlalchemy', 'granian', 'fastapi', 'uniffy.domains'}\n"
        "print(*sorted(heavy & sys.modules.keys()))"
    )
    loaded = subprocess.run(
        [sys.executable, "-c", script], check=True, capture_output=True, text=True
    )

    assert loaded.stdout == "\n"
