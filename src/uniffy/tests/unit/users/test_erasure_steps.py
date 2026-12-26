"""What a failed erasure step may say about itself."""

from uuid import uuid4

import pytest

from uniffy.domains.users.erasure.failures import failure_fields
from uniffy.domains.users.erasure.steps import (
    StepFailure,
    interrupted_organization,
    step_label,
)

_ORGANIZATION_ID = uuid4()
_ADDRESS = "someone@example.com"
_KIND_ONLY = "addresses: ValueError"


def test_a_summary_never_quotes_the_error() -> None:
    summary = StepFailure("addresses", ValueError(f"cannot reach {_ADDRESS}")).summary

    assert summary == _KIND_ONLY


def test_a_log_says_what_failed_and_where_without_quoting_it() -> None:
    def query() -> None:
        try:
            raise KeyError(_ADDRESS)
        except KeyError as cause:
            raise ValueError(f"cannot reach {_ADDRESS}") from cause

    with pytest.raises(ValueError, match="cannot reach") as raised:
        query()

    fields = failure_fields(raised.value)

    assert fields["error_type"] == "ValueError from KeyError"
    assert query.__name__ in fields["trace"]
    assert _ADDRESS not in str(fields)


@pytest.mark.parametrize(
    ("step", "label"),
    [
        (f"organization:{_ORGANIZATION_ID}:notes", "notes"),
        (f"organization:{_ORGANIZATION_ID}:membership_effects", "membership_effects"),
        ("rows:notifications.user_id", "rows"),
        ("early:rows:notifications.user_id", "rows"),
        ("audit", "audit"),
    ],
)
def test_a_label_names_the_kind_of_step_only(step: str, label: str) -> None:
    assert step_label(step) == label


@pytest.mark.parametrize(
    ("last_error", "expected"),
    [
        (f"organization:{_ORGANIZATION_ID}:chat: TimeoutError", _ORGANIZATION_ID),
        (f"organization:{_ORGANIZATION_ID}:chat: RuntimeError", None),
        ("rows:notifications.user_id: TimeoutError", None),
        ("organizations: TimeoutError", None),
        (None, None),
    ],
)
def test_only_an_organization_that_ran_out_of_time_is_put_last(last_error, expected) -> None:
    assert interrupted_organization(last_error) == expected
