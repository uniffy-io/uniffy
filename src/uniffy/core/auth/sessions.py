"""Session-row revocation shared by every "kill this user's sessions" path."""

from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID

from loguru import logger
from sqlalchemy import ColumnElement, and_, update
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.auth.revocation import mark_sessions_revoked, mark_token_version_revoked
from uniffy.core.auth.tokens import REFRESH_TOKEN_LIFETIME
from uniffy.core.models.login.user import User
from uniffy.core.models.login.user_session import UserSession
from uniffy.core.realtime.publisher import publish_token_revoke
from uniffy.core.users.cache import invalidate_user_profile

logger = logger.bind(component="core.auth.sessions")


@dataclass(frozen=True, slots=True)
class RevokedAccess:
    user_id: UUID
    token_version: int
    session_ids: tuple[UUID, ...]


def session_is_live() -> ColumnElement[bool]:
    """Every refresh moves ``last_activity``, so a full lifetime without one means that the
    session's last refresh token has expired and nobody can use it again.
    """
    return and_(
        UserSession.is_revoked.is_(False),
        UserSession.last_activity > datetime.now(UTC) - REFRESH_TOKEN_LIFETIME,
    )


async def stage_revoke_user_sessions(
    session: AsyncSession,
    user_id: UUID,
    *,
    keep_session_id: UUID | None = None,
) -> list[UUID]:
    """Persist revocation so media authorization remains independent of JWT caches."""
    query = update(UserSession).where(
        UserSession.user_id == user_id,
        UserSession.is_revoked.is_(False),
    )
    if keep_session_id is not None:
        query = query.where(UserSession.id != keep_session_id)
    rows = await session.execute(
        query
        .values(is_revoked=True, revoked_at=datetime.now(UTC), replaced_cache_key_seed=None)
        .returning(UserSession.id)
        .execution_options(synchronize_session=False)
    )
    return [row[0] for row in rows.all()]


async def stage_revoke_all_access(session: AsyncSession, user: User) -> RevokedAccess:
    """Invalidate every token the account holds; the caller commits, then finishes."""
    user.token_version = (user.token_version or 0) + 1
    session.add(user)
    session_ids = await stage_revoke_user_sessions(session, user.id)
    return RevokedAccess(
        user_id=user.id,
        token_version=user.token_version,
        session_ids=tuple(session_ids),
    )


async def finish_revoke_all_access_after_commit(revoked: RevokedAccess) -> None:
    """PostgreSQL already refuses the old tokens; these only close what is open right now."""
    await mark_token_version_revoked(revoked.user_id, revoked.token_version)
    await mark_sessions_revoked(revoked.session_ids)
    await invalidate_user_profile(revoked.user_id)
    try:
        await publish_token_revoke(revoked.user_id, revoked.token_version)
    except Exception:
        # Server streams have no periodic recheck, so a lost publish leaves them open to their end.
        logger.opt(exception=True).warning(
            "token revoke publish failed",
            user_id=str(revoked.user_id),
        )
