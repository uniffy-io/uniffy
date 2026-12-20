"""A record of erased accounts kept outside the database, so a restored backup cannot undo one.

The ledger holds an opaque account id and a date per account and nothing that identifies a person.
"""

from datetime import UTC, datetime
from uuid import UUID

from loguru import logger
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.audit import write_audit_event
from uniffy.core.audit.actions import Action
from uniffy.core.auth.sessions import (
    RevokedAccess,
    finish_revoke_all_access_after_commit,
    stage_revoke_all_access,
)
from uniffy.core.json_codec import JSONDecodeError, dumps_bytes, loads
from uniffy.core.models.audit.event import AuditResourceType
from uniffy.core.models.login.account_deletion import (
    OPEN_DELETION_STATUSES,
    AccountDeletion,
    AccountDeletionOrigin,
    AccountDeletionStatus,
)
from uniffy.core.models.login.user import User
from uniffy.core.storage import ObjectNotFoundError, ObjectStorage

logger = logger.bind(component="users.erasure.ledger")

# One object per erased account, so recording one never rewrites the others.
ERASURE_LEDGER_PREFIX = "system/account-erasures/"
_ENTRY_SUFFIX = ".json"
REAPPLIED_REASON = "Erasure re-applied after the database was restored"
_AUTHORED_KEY = "delete_authored_content"
# The driver refuses a statement with more than 32767 bound values.
_LOOKUP_BATCH = 5000


def _entry_key(user_id: UUID) -> str:
    return f"{ERASURE_LEDGER_PREFIX}{user_id}{_ENTRY_SUFFIX}"


def _user_id_from_key(key: str) -> UUID | None:
    name = key.removeprefix(ERASURE_LEDGER_PREFIX).removesuffix(_ENTRY_SUFFIX)
    try:
        return UUID(name)
    except ValueError:
        logger.warning("unexpected object in the account erasure ledger", key=key)
        return None


async def erased_account_ids(storage: ObjectStorage) -> list[UUID]:
    """Read from the key names alone, so the hourly check costs one listing per thousand."""
    erased: list[UUID] = []
    async for key in storage.iter_keys(ERASURE_LEDGER_PREFIX):
        user_id = _user_id_from_key(key)
        if user_id is not None:
            erased.append(user_id)
    return erased


async def _authored_content_choice(storage: ObjectStorage, user_id: UUID) -> bool:
    """The person's choice to have their own messages removed, read only for an account that
    came back, which a restored backup makes rare."""
    try:
        entry = loads(await storage.download_bytes(_entry_key(user_id)))
        return bool(entry.get(_AUTHORED_KEY, False))
    except ObjectNotFoundError:
        return False
    except JSONDecodeError, AttributeError, TypeError:
        logger.warning("unreadable entry in the account erasure ledger", user_id=str(user_id))
        return False


async def record_erasure(
    storage: ObjectStorage, user_id: UUID, *, delete_authored_content: bool
) -> None:
    """Writing the same entry again is harmless, so concurrent and repeated runs need no lock."""
    await storage.upload_bytes(
        _entry_key(user_id),
        dumps_bytes({
            "user_id": str(user_id),
            "erased_at": datetime.now(UTC).isoformat(),
            _AUTHORED_KEY: delete_authored_content,
        }),
        content_type="application/json",
    )


async def reschedule_resurrected_accounts(session: AsyncSession, storage: ObjectStorage) -> int:
    """An account the ledger calls erased but the database holds intact came back with a backup."""
    recorded = await erased_account_ids(storage)
    if not recorded:
        return 0
    resurrected: list[User] = []
    for start in range(0, len(recorded), _LOOKUP_BATCH):
        resurrected.extend(
            (
                await session.execute(
                    select(User)
                    .where(
                        User.id.in_(recorded[start : start + _LOOKUP_BATCH]),
                        User.erased_at.is_(None),
                    )
                    .with_for_update(skip_locked=True)
                )
            )
            .scalars()
            .all()
        )
    now = datetime.now(UTC)
    revoked: list[RevokedAccess] = []
    for user in resurrected:
        deletion = (
            await session.execute(
                select(AccountDeletion)
                .where(
                    AccountDeletion.user_id == user.id,
                    AccountDeletion.status.in_(OPEN_DELETION_STATUSES),
                )
                .with_for_update()
            )
        ).scalar_one_or_none()
        if deletion is not None and deletion.status == AccountDeletionStatus.ERASING:
            # Recorded before its last step by design: this one is still on its way, not back.
            continue
        if deletion is None:
            deletion = AccountDeletion(
                user_id=user.id,
                origin=AccountDeletionOrigin.OPERATOR,
                requested_by_user_id=user.id,
                reason=REAPPLIED_REASON,
                delete_authored_content=await _authored_content_choice(storage, user.id),
                requested_at=now,
                scheduled_for=now,
            )
        # The grace period ended long ago, so signing in must not bring the account back.
        deletion.was_active = False
        deletion.scheduled_for = min(deletion.scheduled_for, now)
        session.add(deletion)
        user.is_active = False
        revoked.append(await stage_revoke_all_access(session, user))
        await write_audit_event(
            session,
            organization_id=None,
            actor_user_id=None,
            action=Action.USER_DELETION_REQUESTED,
            resource_type=AuditResourceType.USER,
            resource_id=user.id,
            details={"deletion_id": str(deletion.id), "reapplied_after_restore": True},
        )
    await session.commit()
    for access in revoked:
        await finish_revoke_all_access_after_commit(access)
    if resurrected:
        logger.warning("erased accounts were found intact and rescheduled", count=len(resurrected))
    return len(resurrected)
