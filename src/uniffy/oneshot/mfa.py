"""Break-glass MFA reset for an operator whose deployment nobody can sign in to."""

import contextlib
from datetime import UTC, datetime

from loguru import logger
from sqlalchemy import delete, select, update

from uniffy.core.audit.actions import Action
from uniffy.core.audit.writer import write_audit_event
from uniffy.core.auth.emails import normalize_email
from uniffy.core.auth.sessions import (
    RevokedAccess,
    finish_revoke_all_access_after_commit,
    stage_revoke_user_sessions,
)
from uniffy.core.models.audit.event import AuditResourceType
from uniffy.core.models.login.user import User
from uniffy.core.models.login.user_mfa import UserMfa
from uniffy.core.models.login.user_recovery_code import UserRecoveryCode
from uniffy.domains.calls.channels import CallsLifecycle
from uniffy.domains.calls.lifecycle import CallEvictionReason
from uniffy.infrastructure.database import close_db, init_db, open_session
from uniffy.infrastructure.valkey.pubsub import close_pubsub, init_pubsub


class UnknownUserError(LookupError):
    pass


async def reset_mfa(email: str, reason: str, *, operator: str) -> None:
    async with contextlib.AsyncExitStack() as resources:
        await init_db(application_name="uniffy-mfa-break-glass")
        resources.push_async_callback(close_db)
        await _open_revoke_publisher(resources)
        await _reset(email, reason, operator=operator)


async def _open_revoke_publisher(resources: contextlib.AsyncExitStack) -> None:
    """Without Valkey the reset still runs; backends then notice it when their reuse window ends."""
    try:
        await init_pubsub()
    except Exception:  # noqa: BLE001
        await close_pubsub()
        logger.warning(
            "Valkey unreachable: running backends apply the reset within "
            "UNIFFY_AUTH_REVOCATION_CACHE_SECONDS"
        )
        return
    resources.push_async_callback(close_pubsub)


async def _reset(email: str, reason: str, *, operator: str) -> None:
    normalized = normalize_email(email)
    async with open_session() as session:
        user = (
            await session.execute(select(User).where(User.email == normalized))
        ).scalar_one_or_none()
        if user is None:
            raise UnknownUserError(f"No user with email {email!r}")

        await session.execute(delete(UserRecoveryCode).where(UserRecoveryCode.user_id == user.id))
        await session.execute(delete(UserMfa).where(UserMfa.user_id == user.id))
        new_version = (user.token_version or 1) + 1
        await session.execute(
            update(User).where(User.id == user.id).values(token_version=new_version)
        )
        revoked_session_ids = await stage_revoke_user_sessions(session, user.id)

        await write_audit_event(
            session,
            organization_id=None,
            actor_user_id=None,
            action=Action.AUTH_MFA_BREAK_GLASS_RESET,
            resource_type=AuditResourceType.USER,
            resource_id=user.id,
            details={
                "kind": "break_glass",
                "target_user_id": str(user.id),
                "target_email": user.email,
                "operator": operator,
                "reason": reason.strip(),
                "ran_at": datetime.now(UTC).isoformat(),
                "revoked_session_count": len(revoked_session_ids),
            },
        )
        await session.commit()
        await finish_revoke_all_access_after_commit(
            RevokedAccess(user.id, new_version, tuple(revoked_session_ids))
        )
        await CallsLifecycle(open_session).evict_user(
            session,
            user.id,
            reason=CallEvictionReason.SESSION_REVOKED,
        )

    logger.info(
        "mfa.break_glass: reset {user_id} by operator {operator}",
        user_id=str(user.id),
        operator=operator,
    )
