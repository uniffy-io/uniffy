"""Process-local reuse of signature verification for tokens presented on every request."""

from __future__ import annotations

import time
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

import jwt


@dataclass(frozen=True, slots=True)
class _Verified:
    payload: dict[str, Any]
    exp: int | None
    nbf: int | None
    iat: int | None


def _time_claim(payload: dict[str, Any], name: str) -> int | None:
    value = payload.get(name)
    return None if value is None else int(value)


class VerifiedTokenCache:
    """Tokens whose signature and type already verified under the current secret.

    Only the exact token string can hit, so nothing unsigned ever enters. Time claims are
    re-checked on every hit with PyJWT's own comparisons and exceptions.
    """

    def __init__(self, max_entries: int, clock: Callable[[], float] | None = None) -> None:
        self._entries: OrderedDict[tuple[str, str], _Verified] = OrderedDict()
        self._max_entries = max_entries
        self._secret: str | None = None
        self._clock = clock

    def __len__(self) -> int:
        return len(self._entries)

    def _bind(self, secret: str) -> None:
        if secret != self._secret:
            self._entries.clear()
            self._secret = secret

    def get(
        self, expected_type: str, token: str, secret: str, leeway: float
    ) -> dict[str, Any] | None:
        self._bind(secret)
        key = (expected_type, token)
        verified = self._entries.get(key)
        if verified is None:
            return None
        # Looked up per call so a patched clock moves this check together with PyJWT's.
        now = self._clock() if self._clock is not None else time.time()
        if verified.iat is not None and verified.iat > now + leeway:
            raise jwt.ImmatureSignatureError("The token is not yet valid (iat)")
        if verified.nbf is not None and verified.nbf > now + leeway:
            raise jwt.ImmatureSignatureError("The token is not yet valid (nbf)")
        if verified.exp is not None and verified.exp <= now - leeway:
            del self._entries[key]
            raise jwt.ExpiredSignatureError("Signature has expired")
        self._entries.move_to_end(key)
        return dict(verified.payload)

    def put(self, expected_type: str, token: str, secret: str, payload: dict[str, Any]) -> None:
        self._bind(secret)
        self._entries[(expected_type, token)] = _Verified(
            payload=dict(payload),
            exp=_time_claim(payload, "exp"),
            nbf=_time_claim(payload, "nbf"),
            iat=_time_claim(payload, "iat"),
        )
        if len(self._entries) > self._max_entries:
            self._entries.popitem(last=False)
