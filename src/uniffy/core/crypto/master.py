"""Master Key Encryption Key (KEK) for the deployment.

A single Fernet on ``UNIFFY_MASTER_KEY`` wraps every per-org and deployment DEK.
The cipher is cached for the process lifetime.
"""

from __future__ import annotations

import functools

from cryptography.fernet import Fernet

from uniffy.core import env
from uniffy.core.crypto.errors import MasterKeyMissingError


@functools.lru_cache(maxsize=1)
def get_master_cipher() -> Fernet:
    """Process-wide Fernet on ``UNIFFY_MASTER_KEY``; missing / invalid is fatal."""
    raw = env.text("UNIFFY_MASTER_KEY").strip()
    if not raw:
        raise MasterKeyMissingError(
            "UNIFFY_MASTER_KEY env var is not set; cannot initialise master cipher"
        )
    try:
        # cryptography >= 51 builds Fernet in Rust and requires the strict
        # url-safe alphabet. `openssl rand -base64` and keys minted before 51
        # spell the same bytes with `+` and `/`, so fold both into `-` and `_`
        # before loading; any genuinely malformed value still fails below.
        key = raw.encode("ascii").replace(b"+", b"-").replace(b"/", b"_")
        return Fernet(key)
    except (ValueError, TypeError) as exc:
        raise MasterKeyMissingError(f"UNIFFY_MASTER_KEY is not a valid Fernet key: {exc}") from exc


def reset_master_cipher_cache() -> None:
    """Test-only: drop the cached master cipher between cases."""
    get_master_cipher.cache_clear()
