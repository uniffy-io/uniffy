from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

import pytest

MODULE_PATH = Path(__file__).parents[5] / "lint" / "capabilities.py"
SPEC = importlib.util.spec_from_file_location("uniffy_capability_lint", MODULE_PATH)
assert SPEC is not None
assert SPEC.loader is not None
CAPABILITIES = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = CAPABILITIES
SPEC.loader.exec_module(CAPABILITIES)


def inspect_source(tmp_path: Path, source: str) -> list[object]:
    path = tmp_path / "sample.py"
    path.write_text(source)
    return CAPABILITIES.inspect_file(path)


@pytest.mark.parametrize(
    "source",
    [
        "value = 1\n",
        'message = "# ty: ignore[missing-argument]"\n',
        'name = "no_type_check"\n',
        "# type: ignore[missing-argument]\nvalue = 1\n",
    ],
)
def test_clean_source_is_accepted(tmp_path: Path, source: str) -> None:
    assert inspect_source(tmp_path, source) == []


@pytest.mark.parametrize(
    "source",
    [
        "call()  # ty: ignore[missing-argument]\n",
        "#ty:ignore\ncall()\n",
    ],
)
def test_ty_ignore_comments_are_rejected(tmp_path: Path, source: str) -> None:
    violations = inspect_source(tmp_path, source)
    assert [violation.message for violation in violations] == ["ty ignore comments are forbidden"]


@pytest.mark.parametrize(
    "source",
    [
        "from typing import no_type_check\n",
        "from typing_extensions import no_type_check as unchecked\n",
        "import typing as t\ndecorator = t.no_type_check\n",
    ],
)
def test_no_type_check_is_rejected(tmp_path: Path, source: str) -> None:
    violations = inspect_source(tmp_path, source)
    assert [violation.message for violation in violations] == ["no_type_check is forbidden"]


@pytest.mark.parametrize(
    "source",
    [
        'logger.warning(f"access denied {path}", user_id=user_id)\n',
        "logger.info(message, **fields)\n",
        'logger.error("lookup failed for {}".format(name), name)\n',
        'logger.debug("moved " + str(count), component="tags")\n',
        'logger.opt(exception=True).info(f"degraded {name}", x=1)\n',
        'logger.bind(task="thumbnail").warning(f"skipped {file_id}", file_id)\n',
        'logger.log("INFO", f"merged {count}", k=1)\n',
        'self._logger.warning(f"publish failed for {key}", component="cache")\n',
        'log.info(f"extracted {pages}", pages=pages)\n',
    ],
)
def test_formatted_log_messages_with_arguments_are_rejected(tmp_path: Path, source: str) -> None:
    violations = inspect_source(tmp_path, source)
    assert [violation.message for violation in violations] == [
        "log message must be a string literal when arguments are passed"
    ]


@pytest.mark.parametrize(
    "source",
    [
        'logger.warning("access denied {}", path, user_id=user_id)\n',
        'logger.info("moved {} assignments", count)\n',
        'logger.info(f"started {name}")\n',
        "logger.exception(message)\n",
        'logger.opt(exception=True).warning("degraded {}", name, component="cache")\n',
        'logger.log("INFO", "merged {}", count, k=1)\n',
        "logger.log(level, message)\n",
        'access_log.info(f"access {path}", **fields)\n',
    ],
)
def test_constant_or_unformatted_log_messages_are_accepted(tmp_path: Path, source: str) -> None:
    assert inspect_source(tmp_path, source) == []


def test_vendored_code_is_not_checked_for_log_messages(tmp_path: Path) -> None:
    path = tmp_path / "src" / "uniffy" / "vendor" / "arq" / "worker.py"
    path.parent.mkdir(parents=True)
    path.write_text('logger.info(f"job {job_id} started", job_id=job_id)\n')
    assert CAPABILITIES.inspect_file(path) == []


JOB_FAILURE_MESSAGE = "a broad except in job code must log, use or re-raise the exception"


def inspect_job_source(tmp_path: Path, handler: str) -> list[str]:
    path = tmp_path / "jobs" / "sample.py"
    path.parent.mkdir()
    path.write_text(f"try:\n    work()\n{handler}")
    return [violation.message for violation in CAPABILITIES.inspect_file(path)]


@pytest.mark.parametrize(
    "handler",
    [
        'except Exception:\n    logger.warning("failed")\n',
        "except Exception:\n    pass\n",
        "except:\n    failed += 1\n",
        "except (ValueError, Exception) as exc:\n    return None\n",
    ],
)
def test_job_code_may_not_drop_the_cause_of_a_failure(tmp_path: Path, handler: str) -> None:
    assert inspect_job_source(tmp_path, handler) == [JOB_FAILURE_MESSAGE]


@pytest.mark.parametrize(
    "handler",
    [
        'except Exception:\n    logger.exception("failed")\n',
        'except Exception:\n    logger.opt(exception=True).warning("failed")\n',
        'except Exception as exc:\n    logger.warning("failed", kind=type(exc).__name__)\n',
        "except Exception:\n    raise\n",
        "except ValueError:\n    pass\n",
    ],
)
def test_job_code_that_keeps_the_cause_is_accepted(tmp_path: Path, handler: str) -> None:
    assert inspect_job_source(tmp_path, handler) == []


def test_code_outside_jobs_may_handle_a_failure_quietly(tmp_path: Path) -> None:
    assert inspect_source(tmp_path, "try:\n    work()\nexcept Exception:\n    pass\n") == []
