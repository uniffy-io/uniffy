"""Turn an account row into an anonymous placeholder that shared content can keep pointing at."""

import os
from datetime import UTC, datetime
from uuid import UUID, uuid4

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.avatars import delete_avatar
from uniffy.core.models.login.password_reset_token import PasswordResetToken
from uniffy.core.models.login.user import User
from uniffy.core.models.login.user_mfa import UserMfa
from uniffy.core.models.login.user_recovery_code import UserRecoveryCode
from uniffy.core.models.login.user_session import UserSession
from uniffy.core.storage import ObjectStorage
from uniffy.core.users.erasure import ERASED_DISPLAY_NAME

ERASED_EMAIL_DOMAIN = "erased.invalid"
_CREDENTIAL_ROWS = (
    PasswordResetToken.user_id,
    UserMfa.user_id,
    UserRecoveryCode.user_id,
    UserSession.user_id,
)


async def lock_account(session: AsyncSession, user_id: UUID) -> User:
    return (
        await session.execute(
            select(User)
            .where(User.id == user_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one()


def scrub_sign_in(user: User) -> None:
    user.hashed_password = None
    # Other devices hold caches encrypted under the old seed; without it they are unreadable.
    user.cache_key_seed = os.urandom(32)
    user.is_active = False
    user.is_system_admin = False
    user.token_version = (user.token_version or 0) + 1


def scrub_identity(user: User) -> None:
    """The replacements are random, so nothing left derives from the person or the id."""
    marker = uuid4().hex
    user.email = f"erased-{marker}@{ERASED_EMAIL_DOMAIN}"
    user.email_verified = False
    user.username = f"erased-{marker}"
    user.pronouns = None
    user.accent_color = None
    user.font_family = None


def scrub_name(user: User) -> None:
    """The placeholder name lives in the row itself, so every surface that shows an author renders
    it without knowing about erasure.
    """
    user.full_name = ERASED_DISPLAY_NAME


def scrub_account(user: User) -> None:
    """Everything at once, whatever earlier steps already took, so an erased account never holds
    more than the placeholder.
    """
    scrub_sign_in(user)
    scrub_identity(user)
    scrub_name(user)
    user.avatar_key = None
    user.erased_at = datetime.now(UTC)


async def stage_credential_removal(session: AsyncSession, user_id: UUID) -> None:
    """Everything that could still sign in goes in one transaction, before anything that can fail."""
    user = await lock_account(session, user_id)
    for column in _CREDENTIAL_ROWS:
        await session.execute(
            delete(column.class_)
            .where(column == user_id)
            .execution_options(synchronize_session=False)
        )
    scrub_sign_in(user)
    session.add(user)


async def stage_name_removal(session: AsyncSession, user_id: UUID) -> None:
    user = await lock_account(session, user_id)
    scrub_name(user)
    session.add(user)


async def remove_avatar(session: AsyncSession, storage: ObjectStorage, user_id: UUID) -> None:
    """The key goes after the objects, so a refused delete is tried again."""
    avatar_key = await session.scalar(select(User.avatar_key).where(User.id == user_id))
    if avatar_key is None:
        return
    await delete_avatar(storage, avatar_key)
    user = await lock_account(session, user_id)
    user.avatar_key = None
    session.add(user)
