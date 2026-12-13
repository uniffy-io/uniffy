"""Billing webhook and event metrics; labels stay bounded, so ids belong in logs only."""

from enum import StrEnum

from prometheus_client import Counter, Gauge

# Any event type billing does not store is counted under this label.
OTHER_EVENT_TYPE = "other"


class WebhookRejection(StrEnum):
    TOO_LARGE = "too_large"
    SIGNATURE = "signature"
    MALFORMED = "malformed"


class EventOutcome(StrEnum):
    APPLIED = "applied"
    # Recorded as processed with a reason, such as an event about a replaced subscription.
    IGNORED = "ignored"
    # Left unprocessed for the reconcile schedule to retry.
    FAILED = "failed"


BILLING_WEBHOOK_RECEIVED = Counter(
    "uniffy_billing_webhook_received_total",
    "Stripe webhook events that passed signature verification",
    ["type"],
)
BILLING_WEBHOOK_REJECTED = Counter(
    "uniffy_billing_webhook_rejected_total",
    "Stripe webhook requests refused before anything was stored",
    ["reason"],
)
BILLING_EVENTS_PROCESSED = Counter(
    "uniffy_billing_events_processed_total",
    "Attempts to apply a stored Stripe event",
    ["type", "outcome"],
)
# Alert when this passes fifteen minutes: Stripe state is then not reaching the caps.
BILLING_OLDEST_UNPROCESSED_EVENT_AGE = Gauge(
    "uniffy_billing_oldest_unprocessed_event_age_seconds",
    "Age of the oldest stored Stripe event not yet applied, 0 when none wait",
    multiprocess_mode="livemostrecent",
)
