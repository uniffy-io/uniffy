"""Password hashing and verification primitives.

A bcrypt round costs hundreds of milliseconds of CPU, so both run in a worker thread (bcrypt
releases the GIL) instead of stalling every request on the event loop.
"""

import asyncio
import functools
import secrets

import bcrypt

# bcrypt reads only the first 72 bytes. bcrypt 5 raises past that instead of
# truncating, so cut here: hashes written by the truncating releases stay valid
# and an oversized login attempt fails as a wrong password, not a server error.
BCRYPT_MAX_BYTES = 72


def _bcrypt_input(password: str) -> bytes:
    return password.encode("utf-8")[:BCRYPT_MAX_BYTES]


def _hash(password: str) -> str:
    return bcrypt.hashpw(_bcrypt_input(password), bcrypt.gensalt(rounds=12)).decode("utf-8")


@functools.cache
def _unmatchable_hash() -> str:
    return _hash(secrets.token_urlsafe(32))


def _verify(plain_password: str, hashed_password: str | None) -> bool:
    if hashed_password is not None:
        try:
            return bcrypt.checkpw(_bcrypt_input(plain_password), hashed_password.encode("utf-8"))
        except ValueError:
            pass  # not a bcrypt hash, so it matches nothing
    # Uniform on purpose: every failure costs one full check.
    bcrypt.checkpw(_bcrypt_input(plain_password), _unmatchable_hash().encode("utf-8"))
    return False


async def hash_password(password: str) -> str:
    return await asyncio.to_thread(_hash, password)


async def verify_password(plain_password: str, hashed_password: str | None) -> bool:
    """No hash (no account, no password) or an unreadable one still costs one full check."""
    return await asyncio.to_thread(_verify, plain_password, hashed_password)


__all__ = ["BCRYPT_MAX_BYTES", "hash_password", "verify_password"]
