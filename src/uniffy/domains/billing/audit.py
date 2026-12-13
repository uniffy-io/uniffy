"""Billing audit rows and the operator notes recorded with them."""

from collections.abc import Mapping
from typing import Any
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.audit import write_audit_event
from uniffy.core.errors import ValidationError
from uniffy.core.models.audit.event import AuditResourceType

MAX_OPERATOR_NOTE_LENGTH = 500


async def stage_billing_audit(
    session: AsyncSession,
    organization_id: UUID,
    actor_user_id: UUID | None,
    *,
    tenant_action: str,
    platform_action: str,
    details: Mapping[str, Any],
    operator_details: Mapping[str, Any] | None = None,
) -> None:
    """The tenant row lives in the organization's log, the system row in the platform feed.
    Operator notes go on the system row only, since the tenant never sees them.
    """
    await write_audit_event(
        session,
        organization_id=organization_id,
        actor_user_id=actor_user_id,
        action=tenant_action,
        resource_type=AuditResourceType.ORGANIZATION,
        resource_id=organization_id,
        details=dict(details),
    )
    await write_audit_event(
        session,
        organization_id=None,
        actor_user_id=actor_user_id,
        action=platform_action,
        resource_type=AuditResourceType.ORGANIZATION,
        resource_id=organization_id,
        details={**details, **(operator_details or {})},
    )


def require_operator_note(field: str, value: str) -> str:
    clean = value.strip()
    label = field.replace("_", " ").capitalize()
    if not clean:
        raise ValidationError(field, f"{label} is required.")
    if len(clean) > MAX_OPERATOR_NOTE_LENGTH:
        raise ValidationError(
            field, f"{label} can be at most {MAX_OPERATOR_NOTE_LENGTH:,} characters."
        )
    return clean
