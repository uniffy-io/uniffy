"""What the audit log says about an account deletion besides that it was requested."""

from collections.abc import Iterable
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.audit import write_audit_event
from uniffy.core.models.audit.event import AuditResourceType
from uniffy.core.models.login.account_deletion import AccountDeletion
from uniffy.domains.users.deletion.preview import OrganizationConsequences


async def stage_hold_event(
    session: AsyncSession,
    deletion: AccountDeletion,
    *,
    action: str,
    actor_user_id: UUID | None,
    reason: str | None,
    carried_over: bool = False,
) -> None:
    """``carried_over`` marks a hold nobody placed on this request: it comes from the person's
    earlier one, or from the ledger after a database was restored.
    """
    await write_audit_event(
        session,
        organization_id=None,
        actor_user_id=actor_user_id,
        action=action,
        resource_type=AuditResourceType.USER,
        resource_id=deletion.user_id,
        details={
            "deletion_id": str(deletion.id),
            "scheduled_for": deletion.scheduled_for.isoformat(),
            "reason": reason,
            "carried_over": carried_over,
        },
    )


async def stage_organization_trail(
    session: AsyncSession,
    deletion: AccountDeletion,
    organizations: Iterable[OrganizationConsequences],
    *,
    action: str,
    actor_user_id: UUID,
) -> None:
    """One event per organization, so its administrators learn of it in time to act.

    Each says only what concerns that organization: never the reason an operator wrote, and never
    that the person belongs to another one.
    """
    for organization in organizations:
        await write_audit_event(
            session,
            organization_id=organization.disposition.organization_id,
            actor_user_id=actor_user_id,
            action=action,
            resource_type=AuditResourceType.USER,
            resource_id=deletion.user_id,
            details={
                "scheduled_for": deletion.scheduled_for.isoformat(),
                "delete_authored_content": (
                    deletion.delete_authored_content and not organization.authored_content_kept
                ),
                "integration_connections": list(organization.integration_connections),
            },
        )
