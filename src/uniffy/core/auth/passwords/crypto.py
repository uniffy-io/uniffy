"""Password hashing and verification primitives."""

import bcrypt

# bcrypt reads only the first 72 bytes. bcrypt 5 raises past that instead of
# truncating, so cut here: hashes written by the truncating releases stay valid
# and an oversized login attempt fails as a wrong password, not a server error.
BCRYPT_MAX_BYTES = 72


def _bcrypt_input(password: str) -> bytes:
    return password.encode("utf-8")[:BCRYPT_MAX_BYTES]


def hash_password(password: str) -> str:
    salt = bcrypt.gensalt(rounds=12)
    hashed = bcrypt.hashpw(_bcrypt_input(password), salt)
    return hashed.decode("utf-8")


def verify_password(plain_password: str, hashed_password: str) -> bool:
    return bcrypt.checkpw(
        _bcrypt_input(plain_password),
        hashed_password.encode("utf-8"),
    )


__all__ = ["BCRYPT_MAX_BYTES", "hash_password", "verify_password"]
