"""Stripe only sends the events an endpoint subscribes to, so the operator setup in .env.example
and the dev forwarder must name exactly the events billing handles.
"""

import re
from pathlib import Path

from uniffy.domains.billing.stripe.objects import StripeEventType

ROOT = Path(__file__).resolve().parents[5]
HANDLED = {event.value for event in StripeEventType}
_SECTION = re.compile(r"######## HOSTED BILLING SECTION ########\n(.*?)\n########", re.S)
_EVENT_LINE = re.compile(r"^#\s+([a-z_]+(?:\.[a-z_]+)+)$", re.M)
_FORWARDED = re.compile(r"- --events\n\s+- ([a-z_.,]+)\n")


def test_the_operator_endpoint_subscribes_to_every_handled_event() -> None:
    section = _SECTION.search((ROOT / ".env.example").read_text())

    assert section is not None
    assert set(_EVENT_LINE.findall(section.group(1))) == HANDLED


def test_the_dev_forwarder_sends_every_handled_event() -> None:
    forwarded = _FORWARDED.search((ROOT / ".docker" / "compose" / "dev.yaml").read_text())

    assert forwarded is not None
    assert set(forwarded.group(1).split(",")) == HANDLED
