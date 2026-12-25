"""Leaving, ownership transfer and soft deletion of an organization."""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

from loguru import logger
from sqlalchemy import ColumnElement, and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.audit import write_audit_event
from uniffy.core.audit.actions import Action
from uniffy.core.errors import (
    FailedPreconditionError,
    NotFoundError,
    PermissionDeniedError,
    ValidationError,
)
from uniffy.core.jobs import enqueue_job
from uniffy.core.json_codec import dumps_str
from uniffy.core.models.audit.event import AuditResourceType
from uniffy.core.models.calls import CallEndReason
from uniffy.core.models.login.organization import Organization
from uniffy.core.models.login.organization_member import OrganizationMember, OrganizationRole
from uniffy.core.models.login.user import User
from uniffy.core.realtime.publisher import publish_membership_revoke_safe
from uniffy.core.search import SearchIndexer
from uniffy.domains.billing.lifecycle import (
    queue_billing_contact_sync,
    queue_deleted_organization_cancel,
    stage_restored_organization_caps,
)
from uniffy.domains.calls.lifecycle import CallRevocationLifecycle
from uniffy.domains.mail.jobs.contracts import SEND_EMAIL
from uniffy.domains.organizations.operations import OrganizationOperations

logger = logger.bind(component="organizations.lifecycle")

PURGE_GRACE_DAYS = 30
OWNER_DELETION_REASON = "Deleted by the organization owner"
_ORG_DELETED_TEMPLATE = "platform/org_deleted"
_OWNERSHIP_RECEIVED_TEMPLATE = "platform/org_ownership_received"
_MAIL_DATE_FORMAT = "%B %d, %Y at %H:%M UTC"


def purge_at_from(deleted_at: datetime | None) -> datetime | None:
    if deleted_at is None:
        return None
    return deleted_at + timedelta(days=PURGE_GRACE_DAYS)


@dataclass(frozen=True, slots=True)
class OwnershipSuccession:
    owner_user_id: UUID
    # False when a remaining co-owner already held the organization.
    promoted: bool


_SUCCESSION_RANK = {
    OrganizationRole.OWNER: 0,
    OrganizationRole.ADMIN: 1,
    OrganizationRole.MEMBER: 2,
}


def _purge_at(org: Organization) -> datetime:
    purge_at = purge_at_from(org.deleted_at)
    if purge_at is None:
        raise ValidationError("organization", "Organization is not deleted")
    return purge_at


async def lock_organization(session: AsyncSession, org_id: UUID) -> Organization:
    """Concurrent deletes queue on this row lock, so the loser sees the winner's deleted_at."""
    org = (
        await session.execute(
            select(Organization)
            .where(Organization.id == org_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if org is None:
        raise NotFoundError("Organization", str(org_id))
    return org


async def _lock_membership(
    session: AsyncSession, user_id: UUID, org_id: UUID
) -> OrganizationMember | None:
    return (
        await session.execute(
            select(OrganizationMember)
            .where(
                OrganizationMember.user_id == user_id,
                OrganizationMember.organization_id == org_id,
            )
            .with_for_update(key_share=True)
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()


async def leave_organization(
    session: AsyncSession,
    *,
    user_id: UUID,
    org_id: UUID,
    search_indexer: SearchIndexer,
    call_lifecycle: CallRevocationLifecycle,
) -> None:
    ops = OrganizationOperations(session)
    await ops.require_org_member(user_id, org_id)

    membership = await _lock_membership(session, user_id, org_id)
    # A concurrent removal already did the work.
    if membership is None or not membership.is_active:
        return
    if membership.role == OrganizationRole.OWNER:
        raise PermissionDeniedError("Transfer ownership before leaving the organization")

    staged = await ops.stage_member_removal(
        membership,
        actor_user_id=user_id,
        action=Action.ORGANIZATION_MEMBER_LEFT,
    )
    await session.commit()
    await ops.finish_member_removal_after_commit(
        staged,
        actor_user_id=user_id,
        search_indexer=search_indexer,
        call_lifecycle=call_lifecycle,
    )


async def transfer_ownership(
    session: AsyncSession,
    *,
    owner_user_id: UUID,
    org_id: UUID,
    new_owner_user_id: UUID,
) -> tuple[OrganizationMember, OrganizationMember]:
    """The previous owner stays on as ADMIN, so the organization always keeps one OWNER."""
    await OrganizationOperations(session).require_org_owner(owner_user_id, org_id)
    if new_owner_user_id == owner_user_id:
        raise ValidationError("new_owner_user_id", "Already the owner")

    members = await _lock_members(
        session, org_id, OrganizationMember.user_id.in_([owner_user_id, new_owner_user_id])
    )
    previous = members.get(owner_user_id)
    if previous is None or not previous[0].is_active or previous[0].role != OrganizationRole.OWNER:
        raise PermissionDeniedError("Requires organization owner privileges")
    previous_owner = previous[0]
    new_owner = _require_eligible_owner(members, new_owner_user_id)
    await _stage_transfer(
        session, [previous_owner], new_owner, org_id=org_id, actor_user_id=owner_user_id
    )
    await session.commit()
    await session.refresh(new_owner)
    await session.refresh(previous_owner)
    await queue_billing_contact_sync(session, org_id)
    return new_owner, previous_owner


async def transfer_ownership_by_operator(
    session: AsyncSession,
    *,
    operator_user_id: UUID,
    org_id: UUID,
    new_owner_user_id: UUID,
    reason: str,
) -> None:
    """For an owner who cannot hand over: locked out, gone, or in a suspended organization.

    Everyone who owned it stays on as ADMIN. The caller has established that the actor is a
    platform operator, whose own access to the organization does not change.
    """
    organization = (
        await session.execute(
            select(Organization)
            .where(Organization.id == org_id)
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if organization is None:
        raise NotFoundError("Organization", str(org_id))
    if organization.deleted_at is not None:
        raise ValidationError("organization", "Cannot transfer a deleted organization")

    involved = or_(
        OrganizationMember.user_id == new_owner_user_id,
        and_(
            OrganizationMember.role == OrganizationRole.OWNER,
            OrganizationMember.is_active.is_(True),
        ),
    )
    # The first pass waits for a transfer already in progress; only the second sees its new owner.
    await _lock_members(session, org_id, involved)
    members = await _lock_members(session, org_id, involved)
    new_owner = _require_eligible_owner(members, new_owner_user_id)
    if new_owner.role == OrganizationRole.OWNER:
        raise ValidationError("new_owner_user_id", "Already the owner")
    await _stage_transfer(
        session,
        [member for member, _ in members.values() if member.user_id != new_owner_user_id],
        new_owner,
        org_id=org_id,
        actor_user_id=operator_user_id,
        operator_reason=reason,
    )
    await session.commit()
    await enqueue_ownership_received_email(
        session, org_id=org_id, new_owner_user_id=new_owner_user_id, by_operator=True
    )
    await queue_billing_contact_sync(session, org_id)


type _LockedMembers = dict[UUID, tuple[OrganizationMember, User]]


async def _lock_members(
    session: AsyncSession, org_id: UUID, condition: ColumnElement[bool]
) -> _LockedMembers:
    """One statement in a fixed order, so two concurrent transfers cannot deadlock."""
    rows = (
        await session.execute(
            select(OrganizationMember, User)
            .join(User, User.id == OrganizationMember.user_id)
            .where(OrganizationMember.organization_id == org_id, condition)
            .order_by(OrganizationMember.user_id)
            .with_for_update(of=OrganizationMember, key_share=True)
            .execution_options(populate_existing=True)
        )
    ).all()
    return {member.user_id: (member, user) for member, user in rows}


def _require_eligible_owner(members: _LockedMembers, user_id: UUID) -> OrganizationMember:
    target = members.get(user_id)
    if target is None or not target[0].is_active:
        raise NotFoundError("Member", str(user_id))
    if not target[1].is_active:
        raise PermissionDeniedError("Ownership can only go to an active account")
    return target[0]


async def _stage_transfer(
    session: AsyncSession,
    previous_owners: list[OrganizationMember],
    new_owner: OrganizationMember,
    *,
    org_id: UUID,
    actor_user_id: UUID,
    operator_reason: str | None = None,
) -> None:
    # Written before the swap so the actor's role snapshot reads OWNER. One event per owner who
    # handed over, or a single one when the organization had lost its last owner.
    previous_ids = [str(member.user_id) for member in previous_owners] or [None]
    for previous_id in previous_ids:
        details: dict[str, Any] = {
            "previous_owner_user_id": previous_id,
            "new_owner_user_id": str(new_owner.user_id),
        }
        if operator_reason is not None:
            details |= {"by_operator": True, "reason": operator_reason}
        await write_audit_event(
            session,
            organization_id=org_id,
            actor_user_id=actor_user_id,
            action=Action.ORGANIZATION_OWNERSHIP_TRANSFERRED,
            resource_type=AuditResourceType.ORGANIZATION,
            resource_id=org_id,
            details=details,
        )
    now = datetime.now(UTC)
    new_owner.role = OrganizationRole.OWNER
    new_owner.updated_at = now
    for member in previous_owners:
        member.role = OrganizationRole.ADMIN
        member.updated_at = now


async def stage_ownership_succession(
    session: AsyncSession, *, org_id: UUID, departing_owner_id: UUID, reason: str
) -> OwnershipSuccession | None:
    """Pass an organization on when its owner's account goes without having named a new owner.

    An account that can act today comes before one that is locked but may return. Within each,
    a remaining owner keeps the organization without anyone being promoted, then an admin comes
    before a member. None when nobody is left who could ever come back to it.
    """
    rows = (
        await session.execute(
            select(OrganizationMember, User.is_active)
            .join(User, User.id == OrganizationMember.user_id)
            .where(
                OrganizationMember.organization_id == org_id,
                OrganizationMember.is_active.is_(True),
                or_(OrganizationMember.user_id == departing_owner_id, User.erased_at.is_(None)),
            )
            .order_by(OrganizationMember.joined_at, OrganizationMember.id)
            .with_for_update(of=OrganizationMember, key_share=True)
            .execution_options(populate_existing=True)
        )
    ).all()
    departing = next((m for m, _ in rows if m.user_id == departing_owner_id), None)
    if departing is None or departing.role != OrganizationRole.OWNER:
        return None
    candidates = sorted(
        ((member, active) for member, active in rows if member.user_id != departing_owner_id),
        key=lambda row: (not row[1], _SUCCESSION_RANK[row[0].role]),
    )
    if not candidates:
        return None
    successor = candidates[0][0]
    now = datetime.now(UTC)
    departing.role = OrganizationRole.ADMIN
    departing.updated_at = now
    if successor.role == OrganizationRole.OWNER:
        await session.flush()
        return OwnershipSuccession(owner_user_id=successor.user_id, promoted=False)
    await write_audit_event(
        session,
        organization_id=org_id,
        actor_user_id=departing_owner_id,
        action=Action.ORGANIZATION_OWNERSHIP_TRANSFERRED,
        resource_type=AuditResourceType.ORGANIZATION,
        resource_id=org_id,
        details={
            "previous_owner_user_id": str(departing_owner_id),
            "new_owner_user_id": str(successor.user_id),
            "reason": reason,
        },
    )
    successor.role = OrganizationRole.OWNER
    successor.updated_at = now
    await session.flush()
    return OwnershipSuccession(owner_user_id=successor.user_id, promoted=True)


async def enqueue_ownership_received_email(
    session: AsyncSession, *, org_id: UUID, new_owner_user_id: UUID, by_operator: bool = False
) -> bool:
    """No colleague chose the new owner, so they learn it from us and not from the admin pages.

    False when the queue refused the mail; the ownership it reports is already committed.
    """
    row = (
        await session.execute(
            select(Organization.name, User.email)
            .select_from(Organization)
            .join(User, User.id == new_owner_user_id)
            .where(Organization.id == org_id)
        )
    ).one_or_none()
    if row is None:
        return True
    org_name, email = row
    try:
        await enqueue_job(
            SEND_EMAIL,
            email,
            _OWNERSHIP_RECEIVED_TEMPLATE,
            dumps_str({"org_name": org_name, "by_operator": by_operator}),
            organization_id=str(org_id),
            idempotency_key=f"{_OWNERSHIP_RECEIVED_TEMPLATE}/{org_id}/{new_owner_user_id}",
            user_id=str(new_owner_user_id),
        )
    except Exception:
        logger.opt(exception=True).warning(
            "ownership received email was not queued", org_id=str(org_id)
        )
        return False
    return True


async def active_member_ids(session: AsyncSession, org_id: UUID) -> list[UUID]:
    rows = (
        await session.execute(
            select(OrganizationMember.user_id)
            .where(OrganizationMember.organization_id == org_id)
            .where(OrganizationMember.is_active.is_(True))
        )
    ).all()
    return [row[0] for row in rows]


async def stage_organization_deletion(
    session: AsyncSession,
    org: Organization,
    *,
    actor_user_id: UUID,
    reason: str,
    action: Action,
) -> list[UUID]:
    """Soft delete; the purge job removes the rows once the grace window ends."""
    org.deleted_at = datetime.now(UTC)
    org.deleted_by_user_id = actor_user_id
    org.deletion_reason = reason
    org.purge_warning_sent_at = None
    session.add(org)

    member_ids = await active_member_ids(session, org.id)

    await write_audit_event(
        session,
        organization_id=org.id,
        actor_user_id=actor_user_id,
        action=action,
        resource_type=AuditResourceType.ORGANIZATION,
        resource_id=org.id,
        details={
            "reason": reason,
            "purge_at": _purge_at(org).isoformat(),
            "members_notified": [str(member_id) for member_id in member_ids],
        },
    )
    return member_ids


async def finish_organization_deletion_after_commit(
    session: AsyncSession,
    org: Organization,
    member_ids: list[UUID],
    *,
    call_lifecycle: CallRevocationLifecycle,
    reason: str,
    deleted_by_owner: bool,
) -> None:
    await call_lifecycle.end_for_organization(session, org.id, CallEndReason.ORG_DELETED)
    for member_id in member_ids:
        await publish_membership_revoke_safe(member_id, org.id)
    await enqueue_org_deleted_emails(session, org, reason, deleted_by_owner=deleted_by_owner)
    await queue_deleted_organization_cancel(session, org.id)


async def stage_organization_restore(
    session: AsyncSession,
    org: Organization,
    *,
    actor_user_id: UUID,
    reason: str,
) -> None:
    if org.purge_started_at is not None:
        raise FailedPreconditionError(
            "The organization is being removed permanently and can no longer be restored"
        )
    org.deleted_at = None
    org.deleted_by_user_id = None
    org.deletion_reason = None
    org.purge_warning_sent_at = None
    session.add(org)
    await stage_restored_organization_caps(session, org.id)
    await write_audit_event(
        session,
        organization_id=org.id,
        actor_user_id=actor_user_id,
        action=Action.ORGANIZATION_RESTORED,
        resource_type=AuditResourceType.ORGANIZATION,
        resource_id=org.id,
        details={"reason": reason},
    )


async def enqueue_org_deleted_emails(
    session: AsyncSession, org: Organization, reason: str, *, deleted_by_owner: bool
) -> None:
    if org.deleted_at is None:
        return
    purge_at = purge_at_from(org.deleted_at)
    owners = (
        await session.execute(
            select(User.id, User.email)
            .join(
                OrganizationMember,
                OrganizationMember.user_id == User.id,
            )
            .where(OrganizationMember.organization_id == org.id)
            .where(OrganizationMember.role == OrganizationRole.OWNER)
            .where(OrganizationMember.is_active.is_(True))
            .where(User.is_active.is_(True))
        )
    ).all()
    if not owners:
        return
    context: dict[str, Any] = {
        "org_name": org.name,
        "deleted_at": org.deleted_at.strftime(_MAIL_DATE_FORMAT),
        "purge_at": (purge_at.strftime(_MAIL_DATE_FORMAT) if purge_at else ""),
        "grace_days": PURGE_GRACE_DAYS,
        "reason": reason,
        "deleted_by_owner": deleted_by_owner,
    }
    for owner_id, email in owners:
        idempotency_key = f"platform_org_deleted/{org.id}/{owner_id}"
        try:
            await enqueue_job(
                SEND_EMAIL,
                email,
                _ORG_DELETED_TEMPLATE,
                dumps_str(context),
                organization_id=str(org.id),
                idempotency_key=idempotency_key,
                user_id=str(owner_id),
            )
        except RuntimeError:
            logger.warning(
                "org_deleted email enqueue skipped: core queue not initialised",
                org_id=str(org.id),
            )
            return


async def delete_organization_by_owner(
    session: AsyncSession,
    *,
    user_id: UUID,
    org_id: UUID,
    confirm_slug: str,
    call_lifecycle: CallRevocationLifecycle,
) -> datetime:
    ops = OrganizationOperations(session)
    await ops.require_org_owner(user_id, org_id)
    org = await lock_organization(session, org_id)
    # A concurrent delete won the row lock.
    if org.deleted_at is not None:
        return _purge_at(org)
    if confirm_slug.strip() != org.slug:
        raise ValidationError("confirm_slug", "Confirmation slug does not match")

    # Ownership must stay valid through commit, even after waiting for the org lock.
    await _lock_membership(session, user_id, org_id)
    await ops.require_org_owner(user_id, org_id)

    member_ids = await stage_organization_deletion(
        session,
        org,
        actor_user_id=user_id,
        reason=OWNER_DELETION_REASON,
        action=Action.ORGANIZATION_DELETED,
    )
    await session.commit()
    await finish_organization_deletion_after_commit(
        session,
        org,
        member_ids,
        call_lifecycle=call_lifecycle,
        reason=OWNER_DELETION_REASON,
        deleted_by_owner=True,
    )
    return _purge_at(org)
