"""Prove again that the signed-in caller holds the account before a destructive action."""

from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.audit import client_ip_for_rate_limit
from uniffy.core.auth.passwords.crypto import verify_password
from uniffy.core.errors import RateLimitExceededError
from uniffy.core.models.login.user import User
from uniffy.core.rate_limit import check_rate_limit
from uniffy.domains.auth.errors import (
    MfaRateLimitedError,
    PasswordRequiredError,
    ReauthenticationFailedError,
    SecondFactorRequiredError,
)
from uniffy.domains.auth.mfa.operations import MfaMethod, MfaOperations
from uniffy.domains.calls.lifecycle import CallRevocationLifecycle

REAUTH_LIMIT_USER = 10
REAUTH_LIMIT_IP = 30
REAUTH_WINDOW_SECONDS = 15 * 60
_SECOND_FACTOR_LOCK_LIMIT = 5


async def second_factor_required(
    session: AsyncSession, user: User, call_lifecycle: CallRevocationLifecycle
) -> bool:
    return await MfaOperations(session, call_lifecycle).load_enabled_mfa(user.id) is not None


async def verify_reauthentication(
    session: AsyncSession,
    user: User,
    *,
    password: str,
    second_factor_code: str | None,
    second_factor_method: str | None,
    call_lifecycle: CallRevocationLifecycle,
) -> None:
    """Every attempt counts against the caller, so a stolen session cannot guess unthrottled."""
    await _count_attempt(user)
    if not user.hashed_password:
        raise PasswordRequiredError
    if not await verify_password(password or "", user.hashed_password):
        raise ReauthenticationFailedError
    await _check_second_factor(
        session,
        user,
        code=second_factor_code,
        method=second_factor_method,
        call_lifecycle=call_lifecycle,
    )


async def verify_second_factor(
    session: AsyncSession,
    user: User,
    *,
    second_factor_code: str | None,
    second_factor_method: str | None,
    call_lifecycle: CallRevocationLifecycle,
) -> None:
    """For a caller whose password was already proven by the token that brought them here."""
    await _count_attempt(user)
    await _check_second_factor(
        session,
        user,
        code=second_factor_code,
        method=second_factor_method,
        call_lifecycle=call_lifecycle,
    )


async def _count_attempt(user: User) -> None:
    await check_rate_limit(
        key=f"rl:auth:reauth:user:{user.id}",
        limit=REAUTH_LIMIT_USER,
        window_seconds=REAUTH_WINDOW_SECONDS,
        resource="confirmation attempts",
    )
    ip = client_ip_for_rate_limit()
    if ip:
        await check_rate_limit(
            key=f"rl:auth:reauth:ip:{ip}",
            limit=REAUTH_LIMIT_IP,
            window_seconds=REAUTH_WINDOW_SECONDS,
            resource="confirmation attempts (per ip)",
        )


async def _check_second_factor(
    session: AsyncSession,
    user: User,
    *,
    code: str | None,
    method: str | None,
    call_lifecycle: CallRevocationLifecycle,
) -> None:
    mfa_ops = MfaOperations(session, call_lifecycle)
    mfa = await mfa_ops.load_enabled_mfa(user.id)
    if mfa is None:
        return
    supplied = (code or "").strip()
    if not supplied:
        raise SecondFactorRequiredError
    chosen = (method or "").strip() or MfaMethod.TOTP
    if chosen not in (MfaMethod.TOTP, MfaMethod.RECOVERY_CODE):
        raise ReauthenticationFailedError
    try:
        verified = await mfa_ops.check_second_factor(mfa, supplied, chosen)
    except MfaRateLimitedError as exc:
        raise RateLimitExceededError(
            resource="verification code attempts",
            limit=_SECOND_FACTOR_LOCK_LIMIT,
            window_seconds=REAUTH_WINDOW_SECONDS,
        ) from exc
    if not verified:
        raise ReauthenticationFailedError
