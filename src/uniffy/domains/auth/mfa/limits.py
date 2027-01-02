"""Locks after failed MFA codes, and replay protection for accepted ones.

Fail-open: when Valkey is unreachable nothing is locked and nothing counts as replayed, so an
outage does not lock every user out of MFA.
"""

from __future__ import annotations

import time
from dataclasses import dataclass
from enum import Enum
from uuid import UUID

from loguru import logger

from uniffy.infrastructure.valkey.ops import get_ops_client, ops_call
from uniffy.infrastructure.valkey.rate import increment_window, read_window

logger = logger.bind(component="auth.mfa.limits")

_NAMESPACE = "mfa"

_USER_KEY = "mfa:verify:user:{user_id}"
_IP_KEY = "mfa:verify:ip:{ip}"
_USED_KEY = "mfa:used:{user_id}:{counter}"

_USER_WINDOW_SECONDS = 15 * 60
_IP_WINDOW_SECONDS = 15 * 60
_USER_MAX_ATTEMPTS = 5
_IP_MAX_ATTEMPTS = 20

_REPLAY_TTL_SECONDS = 90
TOTP_STEP_SECONDS = 30


class RateLimitVerdict(str, Enum):
    """Outcome of recording a verify attempt against the two counters."""

    OK = "ok"
    LOCKED_USER = "locked_user"
    LOCKED_IP = "locked_ip"


@dataclass(frozen=True)
class VerifyLockStatus:
    """Snapshot of the locks before an attempt is recorded."""

    user_locked: bool
    ip_locked: bool


async def is_verify_locked(user_id: UUID, ip: str | None) -> VerifyLockStatus:
    """Return whether either counter is already at its limit.

    Counts nothing. Used as a pre-check inside ``VerifyMfa`` so a locked
    user gets ``429`` without spending Argon2 time on a recovery-code
    verify or running the TOTP comparison.
    """
    user_count = await _failures(_USER_KEY.format(user_id=user_id), _USER_WINDOW_SECONDS)
    ip_count = await _failures(_IP_KEY.format(ip=ip), _IP_WINDOW_SECONDS) if ip else 0
    return VerifyLockStatus(
        user_locked=user_count >= _USER_MAX_ATTEMPTS,
        ip_locked=ip_count >= _IP_MAX_ATTEMPTS,
    )


async def record_verify_attempt(
    user_id: UUID,
    ip: str | None,
    *,
    success: bool,
) -> RateLimitVerdict:
    """Bump the counters for one verify attempt.

    On ``success`` the per-user counter is cleared (the IP counter
    stays -- one IP can be hosting many users, clearing it on every
    success would let a single legitimate user shield an attacker
    racing other accounts). On failure both counters are incremented
    without moving the end of either window.
    """
    user_key = _USER_KEY.format(user_id=user_id)
    if success:
        client = get_ops_client()
        if client is None:
            return RateLimitVerdict.OK
        try:
            async with ops_call(_NAMESPACE, "verify_clear_user"):
                await client.delete(user_key)
        except Exception:  # noqa: BLE001
            pass
        return RateLimitVerdict.OK

    user_count = await _count_failure(user_key, _USER_WINDOW_SECONDS)
    if user_count >= _USER_MAX_ATTEMPTS:
        return RateLimitVerdict.LOCKED_USER

    if ip:
        ip_count = await _count_failure(_IP_KEY.format(ip=ip), _IP_WINDOW_SECONDS)
        if ip_count >= _IP_MAX_ATTEMPTS:
            return RateLimitVerdict.LOCKED_IP

    return RateLimitVerdict.OK


async def mark_code_used(user_id: UUID, counter: int) -> bool:
    """Record a TOTP counter as consumed. Returns ``False`` on replay.

    The 30-second TOTP step the accepted code lives inside is the
    natural counter; storing it for 90 seconds (the maximum drift
    window we accept) is enough to cover both the previous and next
    step that ``valid_window=1`` allows.
    """
    client = get_ops_client()
    if client is None:
        return True
    try:
        async with ops_call(_NAMESPACE, "mark_code_used"):
            stored = await client.set(
                _USED_KEY.format(user_id=user_id, counter=counter),
                "1",
                ex=_REPLAY_TTL_SECONDS,
                nx=True,
            )
    except Exception:  # noqa: BLE001
        logger.opt(exception=True).warning("failed to set MFA replay key")
        return True
    return bool(stored)


def totp_counter_now() -> int:
    """Return the TOTP counter for the current 30-second step."""
    return int(time.time()) // TOTP_STEP_SECONDS


async def _failures(key: str, window_seconds: int) -> int:
    return await read_window(key, window_seconds, namespace=_NAMESPACE) or 0


async def _count_failure(key: str, window_seconds: int) -> int:
    hit = await increment_window(key, window_seconds, namespace=_NAMESPACE)
    return hit[0] if hit else 0
