"""MFA recovery codes: generation, Argon2id hashing and persistence.

A code is twelve base32 characters (60 bits). One Argon2id call costs about 140 ms of CPU and
64 MiB, so hashing and verifying run in a worker thread instead of on the event loop.
"""

from __future__ import annotations

import asyncio
import secrets
from uuid import UUID

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerifyMismatchError
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.login.user_recovery_code import UserRecoveryCode

RECOVERY_CODE_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567"
RECOVERY_CODE_GROUP_LEN = 4
RECOVERY_CODE_GROUPS = 3
RECOVERY_CODE_COUNT = 10

_HASHER = PasswordHasher(
    time_cost=2,
    memory_cost=65536,
    parallelism=2,
)


def generate_recovery_code() -> str:
    """Return one ``xxxx-xxxx-xxxx`` recovery code."""
    groups = [
        "".join(secrets.choice(RECOVERY_CODE_ALPHABET) for _ in range(RECOVERY_CODE_GROUP_LEN))
        for _ in range(RECOVERY_CODE_GROUPS)
    ]
    return "-".join(groups)


def generate_recovery_codes(n: int = RECOVERY_CODE_COUNT) -> list[str]:
    """Return ``n`` fresh recovery codes."""
    return [generate_recovery_code() for _ in range(n)]


async def hash_recovery_code(code: str) -> str:
    return await asyncio.to_thread(_HASHER.hash, _normalise(code))


async def verify_recovery_code(code: str, code_hash: str) -> bool:
    """Constant-time check of a submitted code against one stored hash."""
    return await asyncio.to_thread(_verify, _normalise(code), code_hash)


def _verify(code: str, code_hash: str) -> bool:
    try:
        return _HASHER.verify(code_hash, code)
    except VerifyMismatchError, InvalidHashError:
        return False


def _normalise(code: str) -> str:
    """Lower-case + strip spaces / dashes so users can paste loosely."""
    return code.strip().lower().replace(" ", "").replace("-", "")


async def replace_recovery_codes(
    session: AsyncSession,
    *,
    user_id: UUID,
    codes: list[str],
) -> None:
    """Drop the user's existing rows and persist a fresh batch; the caller commits.

    Hashes first, so the rows the delete locks are not held through about a second of hashing.
    """
    hashes = [await hash_recovery_code(code) for code in codes]
    await session.execute(delete(UserRecoveryCode).where(UserRecoveryCode.user_id == user_id))
    session.add_all(UserRecoveryCode(user_id=user_id, code_hash=code_hash) for code_hash in hashes)
