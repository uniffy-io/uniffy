"""Billing audit pairs: one tenant row, one platform row, operator notes on the platform row."""

from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from uniffy.core.audit.actions import Action
from uniffy.core.errors import ValidationError
from uniffy.core.types import generate_id
from uniffy.domains.billing.audit import (
    MAX_OPERATOR_NOTE_LENGTH,
    require_operator_note,
    stage_billing_audit,
)

ORG_ID = generate_id()
ACTOR_ID = generate_id()


async def test_the_operator_note_reaches_the_platform_row_only() -> None:
    session = MagicMock()
    with patch("uniffy.domains.billing.audit.write_audit_event", AsyncMock()) as write:
        await stage_billing_audit(
            session,
            ORG_ID,
            ACTOR_ID,
            tenant_action=Action.BILLING_COMP_SET,
            platform_action=Action.SYSTEM_BILLING_COMP_SET,
            details={"plan": "team", "seats": 10},
            operator_details={"reason": "design partner"},
        )

    tenant, platform = (call.kwargs for call in write.await_args_list)
    assert (tenant["organization_id"], tenant["action"]) == (ORG_ID, Action.BILLING_COMP_SET)
    assert tenant["details"] == {"plan": "team", "seats": 10}
    assert (platform["organization_id"], platform["action"]) == (
        None,
        Action.SYSTEM_BILLING_COMP_SET,
    )
    assert platform["details"] == {"plan": "team", "seats": 10, "reason": "design partner"}
    assert tenant["resource_id"] == platform["resource_id"] == ORG_ID
    assert tenant["actor_user_id"] == platform["actor_user_id"] == ACTOR_ID


async def test_without_operator_details_both_rows_carry_the_same_details() -> None:
    with patch("uniffy.domains.billing.audit.write_audit_event", AsyncMock()) as write:
        await stage_billing_audit(
            MagicMock(),
            ORG_ID,
            None,
            tenant_action=Action.BILLING_COMP_EXPIRED,
            platform_action=Action.SYSTEM_BILLING_COMP_EXPIRED,
            details={"plan": "business"},
        )

    tenant, platform = (call.kwargs["details"] for call in write.await_args_list)
    assert tenant == platform == {"plan": "business"}


class TestOperatorNote:
    def test_the_note_is_trimmed(self) -> None:
        assert require_operator_note("reason", "  beta partner  ") == "beta partner"

    @pytest.mark.parametrize(
        ("value", "message"),
        [
            ("", "Reason is required."),
            ("   ", "Reason is required."),
            ("x" * (MAX_OPERATOR_NOTE_LENGTH + 1), "Reason can be at most 500 characters."),
        ],
    )
    def test_a_blank_or_long_note_is_refused_in_plain_words(self, value: str, message: str) -> None:
        with pytest.raises(ValidationError) as refused:
            require_operator_note("reason", value)

        assert (refused.value.field, refused.value.message) == ("reason", message)
