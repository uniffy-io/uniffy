from __future__ import annotations

import bcrypt
import pytest

from uniffy.core.auth.passwords.crypto import BCRYPT_MAX_BYTES, hash_password, verify_password
from uniffy.core.auth.passwords.policy import validate_password
from uniffy.core.errors import ValidationError

LONG_MULTIBYTE = "Pässwörd-ünïcödé-" * 6


def test_long_multibyte_password_hashes_and_verifies() -> None:
    assert len(LONG_MULTIBYTE.encode("utf-8")) > BCRYPT_MAX_BYTES

    hashed = hash_password(LONG_MULTIBYTE)

    assert verify_password(LONG_MULTIBYTE, hashed)
    assert not verify_password("something else entirely", hashed)


def test_hash_from_truncating_bcrypt_still_verifies() -> None:
    truncated = LONG_MULTIBYTE.encode("utf-8")[:BCRYPT_MAX_BYTES]
    stored = bcrypt.hashpw(truncated, bcrypt.gensalt(rounds=4)).decode("utf-8")

    assert verify_password(LONG_MULTIBYTE, stored)


def test_oversized_login_attempt_is_a_wrong_password() -> None:
    stored = bcrypt.hashpw(b"correct horse battery", bcrypt.gensalt(rounds=4)).decode("utf-8")

    assert not verify_password("x" * 500, stored)


def test_policy_caps_bytes_not_characters() -> None:
    validate_password("a" * BCRYPT_MAX_BYTES)

    with pytest.raises(ValidationError):
        validate_password("a" * (BCRYPT_MAX_BYTES + 1))
    with pytest.raises(ValidationError):
        validate_password("é" * 40)
