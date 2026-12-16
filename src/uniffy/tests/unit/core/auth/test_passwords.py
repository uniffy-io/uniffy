from __future__ import annotations

import asyncio

import bcrypt
import pytest

from uniffy.core.auth.passwords import crypto
from uniffy.core.auth.passwords.crypto import BCRYPT_MAX_BYTES, hash_password, verify_password
from uniffy.core.auth.passwords.policy import validate_password
from uniffy.core.errors import ValidationError

LONG_MULTIBYTE = "Pässwörd-ünïcödé-" * 6


async def test_long_multibyte_password_hashes_and_verifies() -> None:
    assert len(LONG_MULTIBYTE.encode("utf-8")) > BCRYPT_MAX_BYTES

    hashed = await hash_password(LONG_MULTIBYTE)

    assert await verify_password(LONG_MULTIBYTE, hashed)
    assert not await verify_password("something else entirely", hashed)


async def test_hash_from_truncating_bcrypt_still_verifies() -> None:
    truncated = LONG_MULTIBYTE.encode("utf-8")[:BCRYPT_MAX_BYTES]
    stored = bcrypt.hashpw(truncated, bcrypt.gensalt(rounds=4)).decode("utf-8")

    assert await verify_password(LONG_MULTIBYTE, stored)


async def test_oversized_login_attempt_is_a_wrong_password() -> None:
    stored = bcrypt.hashpw(b"correct horse battery", bcrypt.gensalt(rounds=4)).decode("utf-8")

    assert not await verify_password("x" * 500, stored)


async def test_hashing_leaves_the_event_loop_free() -> None:
    ticks = 0

    async def tick() -> None:
        nonlocal ticks
        while True:
            ticks += 1
            await asyncio.sleep(0)

    ticker = asyncio.create_task(tick())
    await hash_password("correct horse battery")
    ticker.cancel()
    assert ticks > 1


async def test_a_missing_hash_still_spends_one_full_check(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cheap = bcrypt.hashpw(b"unrelated", bcrypt.gensalt(rounds=4)).decode("utf-8")
    monkeypatch.setattr(crypto, "_unmatchable_hash", lambda: cheap)
    checked: list[bytes] = []
    real_checkpw = bcrypt.checkpw

    def spy(password: bytes, hashed: bytes) -> bool:
        checked.append(hashed)
        return real_checkpw(password, hashed)

    monkeypatch.setattr(crypto.bcrypt, "checkpw", spy)

    assert not await verify_password("unrelated", None)
    assert checked == [cheap.encode("utf-8")]


async def test_an_unreadable_hash_fails_like_a_missing_one(monkeypatch: pytest.MonkeyPatch) -> None:
    cheap = bcrypt.hashpw(b"x", bcrypt.gensalt(rounds=4)).decode("utf-8")
    monkeypatch.setattr(crypto, "_unmatchable_hash", lambda: cheap)

    assert not await verify_password("x", "x")


def test_policy_caps_bytes_not_characters() -> None:
    validate_password("a" * BCRYPT_MAX_BYTES)

    with pytest.raises(ValidationError):
        validate_password("a" * (BCRYPT_MAX_BYTES + 1))
    with pytest.raises(ValidationError):
        validate_password("é" * 40)
