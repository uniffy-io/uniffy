from typing import Any

import pytest

from uniffy.workers.reports import read_job_report


@pytest.mark.parametrize("result", [None, 3, "failed", {}, {"count": 1}, {"status": None}])
def test_a_result_without_a_status_has_no_report(result: Any) -> None:
    assert read_job_report(result) is None


@pytest.mark.parametrize("key", ["error", "reason", "failure"])
def test_a_failed_status_carries_its_reason(key: str) -> None:
    report = read_job_report({"status": "failed", key: "unreachable"})

    assert report is not None
    assert report.failed
    assert report.reason == "unreachable"


def test_a_skip_is_not_a_failure() -> None:
    report = read_job_report({"status": "skipped", "reason": "lock_held"})

    assert report is not None
    assert not report.failed
    assert (report.status, report.reason) == ("skipped", "lock_held")


def test_a_long_reason_is_cut() -> None:
    report = read_job_report({"status": "error", "error": "x" * 5000})

    assert report is not None
    assert report.reason is not None
    assert len(report.reason) < 1000
