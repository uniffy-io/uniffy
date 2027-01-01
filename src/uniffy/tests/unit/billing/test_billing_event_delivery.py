"""Stripe only sends the events an endpoint subscribes to, so the operator setup in .env.example
and the dev forwarder must name exactly the events billing handles.
"""

import re
from pathlib import Path

from uniffy.domains.billing.stripe.objects import StripeEventType

ROOT = Path(__file__).resolve().parents[5]
HANDLED = {event.value for event in StripeEventType}
_WEBHOOK_NOTES = re.compile(r"((?:^#.*\n)+)UNIFFY_STRIPE_WEBHOOK_SECRET=", re.M)
_EVENT_LINE = re.compile(r"^#\s+([a-z_]+(?:\.[a-z_]+)+)$", re.M)
_FORWARDED = re.compile(r"--events ([a-z_.,]+)")


def test_the_operator_endpoint_subscribes_to_every_handled_event() -> None:
    notes = _WEBHOOK_NOTES.search((ROOT / ".env.example").read_text())

    assert notes is not None
    assert set(_EVENT_LINE.findall(notes.group(1))) == HANDLED


def test_the_dev_forwarder_sends_every_handled_event() -> None:
    forwarded = _FORWARDED.search((ROOT / ".docker" / "compose" / "dev.yaml").read_text())

    assert forwarded is not None
    assert set(forwarded.group(1).split(",")) == HANDLED
