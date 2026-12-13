"""Stripe webhook signatures: HMAC-SHA256 of `{t}.{body}` under the endpoint's signing secret."""

import hashlib
import hmac

SIGNATURE_TOLERANCE_SECONDS = 300
# Stripe sends one v1 entry per active secret; a rolled secret overlaps with the next.
_MAX_SIGNATURES = 8
# Unix seconds fit ten digits until the year 2286.
_MAX_TIMESTAMP_DIGITS = 10


def verify_signature(
    payload: bytes,
    header: str | None,
    secret: str,
    *,
    now: float,
    tolerance_seconds: int = SIGNATURE_TOLERANCE_SECONDS,
) -> bool:
    if not header or not secret:
        return False
    timestamp: str | None = None
    signatures: list[str] = []
    for part in header.split(","):
        name, separator, value = part.strip().partition("=")
        if not separator:
            continue
        if name == "t":  # noqa: PLR2004 - Stripe-Signature field
            timestamp = value
        elif name == "v1" and len(signatures) < _MAX_SIGNATURES:  # noqa: PLR2004 - Stripe-Signature field
            signatures.append(value)
    if timestamp is None or not signatures:
        return False
    signed_at = _unix_seconds(timestamp)
    if signed_at is None:
        return False
    # Replays outside the window fail even with a valid signature.
    if abs(now - signed_at) > tolerance_seconds:
        return False
    expected = hmac.new(
        secret.encode(), timestamp.encode() + b"." + payload, hashlib.sha256
    ).hexdigest()
    # Bytes, because compare_digest refuses non-ASCII text a forged header could carry.
    return any(
        hmac.compare_digest(expected.encode(), signature.encode()) for signature in signatures
    )


def _unix_seconds(value: str) -> int | None:
    """ASCII digits only: `str.isdigit` also takes "²", and `int` refuses past 4,300 digits."""
    if not 0 < len(value) <= _MAX_TIMESTAMP_DIGITS or not (value.isascii() and value.isdigit()):
        return None
    return int(value)
