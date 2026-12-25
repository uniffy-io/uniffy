"""Operator metrics of account erasure; accounts belong in logs, never in labels."""

from prometheus_client import Counter, Gauge

ERASURE_STEP_FAILURES = Counter(
    "uniffy_account_erasure_step_failures_total",
    "Erasure steps that failed and wait for the next run",
    ["step"],
)
ERASURES_OVERDUE = Gauge(
    "uniffy_account_erasures_overdue",
    "Accounts past their deletion date that the last run left unfinished, held ones aside",
    multiprocess_mode="livemostrecent",
)
# Alert when this passes a few hours: an hourly run then keeps failing on the same account.
OLDEST_OVERDUE_ERASURE_AGE = Gauge(
    "uniffy_account_erasure_oldest_overdue_age_seconds",
    "Time since the deletion date of the longest overdue account, 0 when none is overdue",
    multiprocess_mode="livemostrecent",
)
