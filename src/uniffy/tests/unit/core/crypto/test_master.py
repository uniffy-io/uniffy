"""Master cipher lifecycle + error handling."""

from __future__ import annotations

import pytest
from cryptography.fernet import Fernet

from uniffy.core.crypto.errors import MasterKeyMissingError
from uniffy.core.crypto.master import (
    get_master_cipher,
    reset_master_cipher_cache,
)


@pytest.fixture(autouse=True)
def _reset_master_cache():
    reset_master_cipher_cache()
    yield
    reset_master_cipher_cache()


def test_get_master_cipher_round_trip(monkeypatch: pytest.MonkeyPatch) -> None:
    key = Fernet.generate_key().decode("ascii")
    monkeypatch.setenv("UNIFFY_MASTER_KEY", key)
    cipher = get_master_cipher()
    token = cipher.encrypt(b"hello")
    assert cipher.decrypt(token) == b"hello"


def test_get_master_cipher_accepts_standard_base64_key(monkeypatch: pytest.MonkeyPatch) -> None:
    # cryptography >= 51 accepts only the strict url-safe alphabet; legacy keys
    # (e.g. `openssl rand -base64`) spell the same bytes with `+` and `/`.
    key = (
        Fernet.generate_key()
        .decode("ascii")
        .replace("-", "+")  # noqa: S105
        .replace("_", "/")
    )
    monkeypatch.setenv("UNIFFY_MASTER_KEY", key)
    cipher = get_master_cipher()
    token = cipher.encrypt(b"hello")
    assert cipher.decrypt(token) == b"hello"


def test_get_master_cipher_missing_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("UNIFFY_MASTER_KEY", raising=False)
    with pytest.raises(MasterKeyMissingError):
        get_master_cipher()


def test_get_master_cipher_invalid_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("UNIFFY_MASTER_KEY", "not-a-valid-fernet-key")
    with pytest.raises(MasterKeyMissingError):
        get_master_cipher()
