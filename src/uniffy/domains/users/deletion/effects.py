"""What follows a committed deletion or restore, whether or not the caller waits for it."""

import asyncio
from collections.abc import Awaitable, Callable, Coroutine
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from loguru import logger
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.auth.sessions import RevokedAccess, finish_revoke_all_access_after_commit
from uniffy.core.models.login.account_deletion import AccountDeletion
from uniffy.core.models.login.organization import Organization
from uniffy.core.models.login.organization_member import OrganizationMember
from uniffy.core.users.cache import invalidate_user_profile
from uniffy.core.users.deletion import restorable_by_owner
from uniffy.domains.calls.lifecycle import CallEvictionReason, CallRevocationLifecycle
from uniffy.domains.directory.projection import invalidate_directory
from uniffy.domains.organizations.lifecycle import finish_organization_deletion_after_commit
from uniffy.domains.users.deletion.mail import (
    CANCELLED_TEMPLATE,
    SCHEDULED_TEMPLATE,
    enqueue_account_mail,
    format_mail_date,
)
from uniffy.infrastructure.database import open_session

logger = logger.bind(component="users.deletion.effects")

ACCOUNT_DELETION_ORGANIZATION_REASON = "Deleted with the owner's account"

# The event loop keeps only weak references to tasks.
_finishing: set[asyncio.Task[None]] = set()


@dataclass(frozen=True, slots=True)
class CommittedDeletion:
    deletion: AccountDeletion
    email: str
    revoked: RevokedAccess
    deleted_organizations: list[tuple[Organization, list[UUID]]]
    grace_days: int
    by_operator: bool


async def commit_and_finish(
    session: AsyncSession, effects: Callable[[], Coroutine[Any, Any, None]]
) -> None:
    """Commit, then run the effects to their end even when the caller is cancelled.

    A deadline or a closed tab cancels a request at any await. The commit is waited out, because
    only its outcome tells whether the effects are owed. The effects run in a task of their own and
    open their own database sessions, since the request's session closes with the request.
    """
    committing = asyncio.create_task(session.commit())
    cancelled = False
    while not committing.done():
        try:
            await asyncio.wait({committing})
        except asyncio.CancelledError:
            cancelled = True
    failure = committing.exception()
    if failure is not None:
        if cancelled:
            raise asyncio.CancelledError
        raise failure
    finishing = asyncio.create_task(effects())
    _finishing.add(finishing)
    finishing.add_done_callback(_finishing.discard)
    if cancelled:
        raise asyncio.CancelledError
    await asyncio.shield(finishing)


async def guarded(effect: str, step: Callable[[], Awaitable[None]]) -> None:
    """The deletion is already committed, so one failed effect must not skip the others."""
    try:
        await step()
    except Exception:
        logger.opt(exception=True).warning("account deletion effect failed", effect=effect)


async def finish_deletion(
    committed: CommittedDeletion, *, call_lifecycle: CallRevocationLifecycle
) -> None:
    deletion = committed.deletion

    async def evict_calls() -> None:
        async with open_session() as session:
            await call_lifecycle.evict_user(
                session, deletion.user_id, reason=CallEvictionReason.USER_DEACTIVATED
            )

    async def finish_organization(organization: Organization, member_ids: list[UUID]) -> None:
        async with open_session() as session:
            await finish_organization_deletion_after_commit(
                session,
                organization,
                member_ids,
                call_lifecycle=call_lifecycle,
                reason=ACCOUNT_DELETION_ORGANIZATION_REASON,
                deleted_by_owner=True,
            )

    await guarded("revoke_access", lambda: finish_revoke_all_access_after_commit(committed.revoked))
    await guarded("evict_calls", evict_calls)
    await guarded("directories", lambda: _invalidate_directories(deletion.user_id))
    for organization, member_ids in committed.deleted_organizations:
        await guarded(
            "organization_deletion",
            lambda organization=organization, member_ids=member_ids: finish_organization(
                organization, member_ids
            ),
        )
    await enqueue_account_mail(
        email=committed.email,
        template=SCHEDULED_TEMPLATE,
        context={
            "by_operator": committed.by_operator,
            "grace_days": committed.grace_days,
            "restorable": restorable_by_owner(deletion),
            "scheduled_for": format_mail_date(deletion.scheduled_for),
            "deleted_organizations": ", ".join(
                organization.name for organization, _ in committed.deleted_organizations
            ),
        },
        deletion_id=deletion.id,
        user_id=deletion.user_id,
    )


async def finish_cancellation(
    deletion: AccountDeletion, *, email: str | None, active: bool, by_operator: bool
) -> None:
    await guarded("profile_cache", lambda: invalidate_user_profile(deletion.user_id))
    await guarded("directories", lambda: _invalidate_directories(deletion.user_id))
    if email is None:
        return
    await enqueue_account_mail(
        email=email,
        template=CANCELLED_TEMPLATE,
        context={"by_operator": by_operator, "active": active},
        deletion_id=deletion.id,
        user_id=deletion.user_id,
    )


async def _invalidate_directories(user_id: UUID) -> None:
    """People pages and the org chart are cached per organization and list active accounts."""
    async with open_session() as session:
        organization_ids = (
            (
                await session.execute(
                    select(OrganizationMember.organization_id).where(
                        OrganizationMember.user_id == user_id,
                        OrganizationMember.is_active.is_(True),
                    )
                )
            )
            .scalars()
            .all()
        )
    for organization_id in organization_ids:
        await invalidate_directory(organization_id)
