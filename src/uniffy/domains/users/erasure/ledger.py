"""A record of erased accounts kept outside the database, so a restored backup cannot undo one.

The ledger holds an opaque account id and a date per line and nothing that identifies a person.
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
from uniffy.core.json_codec import JSONDecodeError, dumps_str, loads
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

ERASURE_LEDGER_KEY = "system/account-erasures.jsonl"
REAPPLIED_REASON = "Erasure re-applied after the database was restored"
_AUTHORED_KEY = "delete_authored_content"
# The driver refuses a statement with more than 32767 bound values.
_LOOKUP_BATCH = 5000


async def _read_lines(storage: ObjectStorage) -> list[str]:
    try:
        raw = await storage.download_bytes(ERASURE_LEDGER_KEY)
    except ObjectNotFoundError:
        return []
    return [line for line in raw.decode().splitlines() if line.strip()]


async def _recorded_erasures(storage: ObjectStorage) -> dict[UUID, bool]:
    """Each erased account with the person's choice to have their own messages removed."""
    recorded: dict[UUID, bool] = {}
    for line in await _read_lines(storage):
        try:
            entry = loads(line)
            recorded.setdefault(UUID(entry["user_id"]), bool(entry.get(_AUTHORED_KEY, False)))
        except JSONDecodeError, AttributeError, KeyError, TypeError, ValueError:
            logger.warning("unreadable line in the account erasure ledger")
    return recorded


async def erased_account_ids(storage: ObjectStorage) -> list[UUID]:
    return list(await _recorded_erasures(storage))


async def record_erasure(
    storage: ObjectStorage, user_id: UUID, *, delete_authored_content: bool
) -> None:
    """One writer at a time: the caller runs under the erasure job's lock."""
    lines = await _read_lines(storage)
    if any(str(user_id) in line for line in lines):
        return
    lines.append(
        dumps_str({
            "user_id": str(user_id),
            "erased_at": datetime.now(UTC).isoformat(),
            _AUTHORED_KEY: delete_authored_content,
        })
    )
    await storage.upload_bytes(
        ERASURE_LEDGER_KEY,
        ("\n".join(lines) + "\n").encode(),
        content_type="application/x-ndjson",
    )


async def reschedule_resurrected_accounts(session: AsyncSession, storage: ObjectStorage) -> int:
    """An account the ledger calls erased but the database holds intact came back with a backup."""
    choices = await _recorded_erasures(storage)
    recorded = list(choices)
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
                delete_authored_content=choices[user.id],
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
