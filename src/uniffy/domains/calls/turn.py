"""Ephemeral TURN credentials, for an external TURN server or for LiveKit's own relay."""

import base64
import hashlib
import hmac
import time
from dataclasses import dataclass
from uuid import UUID

from uniffy.domains.calls.config import TurnConfig

_BASE62 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"


@dataclass(frozen=True)
class TurnCredentials:
    urls: tuple[str, ...]
    username: str
    credential: str


def mint_turn_credentials(user_id: UUID, config: TurnConfig) -> TurnCredentials:
    """One username/credential pair covers every URL.

    ICE servers are fixed at connect time, so the TTL must outlive the longest
    plausible call; reconnects mint fresh credentials via a new JoinCall.
    """
    expiry_unix = int(time.time()) + config.credential_ttl_seconds
    if config.livekit_api_key:
        username, credential = _livekit_login(
            config.livekit_api_key, config.shared_secret, user_id, expiry_unix
        )
    else:
        username, credential = _turn_rest_login(config.shared_secret, user_id, expiry_unix)
    return TurnCredentials(urls=config.server_urls, username=username, credential=credential)


def _turn_rest_login(secret: str, user_id: UUID, expiry_unix: int) -> tuple[str, str]:
    username = f"{expiry_unix}:{user_id}"
    digest = hmac.new(secret.encode(), username.encode(), hashlib.sha1).digest()
    return username, base64.b64encode(digest).decode()


def _livekit_login(api_key: str, secret: str, user_id: UUID, expiry_unix: int) -> tuple[str, str]:
    """LiveKit 1.12 and newer check this format in `TURNAuthHandler` (pkg/service/turn.go).

    It is no public API. LiveKit hands it to clients itself, but only with its own IP
    address for UDP, and clients need the DNS name.
    """
    username = f"{api_key}|{user_id}|{expiry_unix}"
    digest = hashlib.sha256(f"{secret}|{user_id}|{expiry_unix}".encode()).digest()
    return _base62(username.encode()), _base62(digest)


def _base62(data: bytes) -> str:
    """The variable length base62 of github.com/jxskiss/base62, read from the last bit backwards."""
    bits = int.from_bytes(data)
    left = len(data) * 8
    encoded = []
    while left > 0:
        value, size = bits & 0b111111, 6
        # Values from 62 do not fit the alphabet, so everything that ends like them takes 5 bits.
        if value & 0b11110 == 0b11110:
            if left > 6 or value > 0b11111:
                size = 5
            value &= 0b11111
        encoded.append(_BASE62[value])
        bits >>= size
        left -= size
    return "".join(encoded)
