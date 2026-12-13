"""Why a waiting change's charge stopped is read from its invoice's payment intents."""

from typing import Any

import pytest

from uniffy.domains.billing.pending import PaymentIssue, payment_issue


def _invoice(*statuses: str | None) -> dict[str, Any]:
    rows = [
        {"payment": {"type": "payment_intent", "payment_intent": {"status": status}}}
        for status in statuses
    ]
    return {"id": "in_wait", "payments": {"data": rows}}


@pytest.mark.parametrize(
    ("invoice", "issue"),
    [
        (_invoice("requires_action"), PaymentIssue.AUTHENTICATION_REQUIRED),
        (_invoice("requires_payment_method"), PaymentIssue.DECLINED),
        # A retry after a decline asks for authentication on the newest attempt.
        (_invoice("canceled", "requires_action"), PaymentIssue.AUTHENTICATION_REQUIRED),
        # Not expanded, or not listed at all: paying on the hosted page settles it either way.
        ({"id": "in_wait", "payments": {"data": [{"payment": {"payment_intent": "pi_1"}}]}}, None),
        ({"id": "in_wait"}, None),
    ],
    ids=["authentication", "declined", "retry_needs_authentication", "unexpanded", "unlisted"],
)
def test_the_issue_follows_the_payment_intent(
    invoice: dict[str, Any], issue: PaymentIssue | None
) -> None:
    assert payment_issue(invoice) is (issue or PaymentIssue.DECLINED)
