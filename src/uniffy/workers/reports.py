"""Read the outcome a job handler describes in its return value."""

from typing import Any, Final

from uniffy.vendor.arq.typing import JobReport

_FAILED_STATUSES: Final = frozenset({"error", "failed"})
_REASON_KEYS: Final = ("error", "reason", "failure")
_REASON_LIMIT = 300


def read_job_report(result: Any) -> JobReport | None:
    """ARQ counts every return as a success, so a caught failure shows only in the result."""
    if not isinstance(result, dict) or not isinstance(result.get("status"), str):
        return None
    status = str(result["status"]).lower()
    reason = next((str(result[key]) for key in _REASON_KEYS if result.get(key)), None)
    return JobReport(
        status=status,
        reason=reason[:_REASON_LIMIT] if reason else None,
        failed=status in _FAILED_STATUSES,
    )
