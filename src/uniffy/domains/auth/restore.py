"""The single-purpose token a sign-in hands out for an account that is scheduled for deletion."""

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import jwt

from uniffy.core.auth.tokens import get_secret_key

TOKEN_TYPE_ACCOUNT_RESTORE = "account_restore"
ACCOUNT_RESTORE_EXPIRE_MINUTES = 5


def create_account_restore_token(user_id: UUID, *, token_version: int) -> str:
    """Bound to the token version, so any later revocation of the account kills it too."""
    now = datetime.now(UTC)
    payload: dict[str, Any] = {
        "sub": str(user_id),
        "iat": now,
        "exp": now + timedelta(minutes=ACCOUNT_RESTORE_EXPIRE_MINUTES),
        "type": TOKEN_TYPE_ACCOUNT_RESTORE,
        "tkv": token_version,
    }
    return jwt.encode(payload, get_secret_key(), algorithm="HS256")


def decode_account_restore_token(token: str) -> dict[str, Any]:
    payload = jwt.decode(token, get_secret_key(), algorithms=["HS256"])
    if payload.get("type") != TOKEN_TYPE_ACCOUNT_RESTORE:
        raise jwt.InvalidTokenError("Not an account restore token")
    return payload
