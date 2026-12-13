"""Opaque keyset cursors for list endpoints ordered by ``(sort value, row id)``."""

import base64
from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID

from uniffy.core.errors import StaleCursorError, ValidationError
from uniffy.core.json_codec import dumps_bytes, loads

type KeysetValue = datetime | str | int

# One payload key per value type, so a cursor issued for a timestamp sort is never
# read back as a name or size position.
_VALUE_KEYS: dict[type, str] = {datetime: "t", str: "s", int: "n"}
_INT64_MIN = -(2**63)
_INT64_MAX = 2**63 - 1
_NUL = "\x00"


@dataclass(frozen=True, slots=True)
class KeysetCursor[V: KeysetValue]:
    value: V
    row_id: UUID


def encode_keyset_cursor(
    value: KeysetValue,
    row_id: UUID,
    fingerprint: str | None = None,
) -> str:
    """Cursor after the row at ``(value, row_id)``.

    The fingerprint names the query shape the cursor was issued for, so it cannot
    resume a listing with a different sort or filter.
    """
    if isinstance(value, bool) or type(value) not in _VALUE_KEYS:
        raise TypeError(f"Unsupported keyset value type: {type(value).__name__}")
    serialized = value.isoformat() if isinstance(value, datetime) else value
    payload: dict[str, str | int] = {_VALUE_KEYS[type(value)]: serialized, "i": str(row_id)}
    if fingerprint is not None:
        payload["f"] = fingerprint
    return base64.urlsafe_b64encode(dumps_bytes(payload)).decode("ascii").rstrip("=")


def decode_keyset_cursor[V: KeysetValue](
    token: str,
    value_type: type[V],
    *,
    fingerprint: str | None = None,
    field: str = "cursor",
) -> KeysetCursor[V]:
    """Read a cursor back, reporting a tampered, stale or foreign one against ``field``."""
    try:
        padding = "=" * (-len(token) % 4)
        data = loads(base64.urlsafe_b64decode((token + padding).encode("ascii")))
        issued_for = data.get("f")
    except (ValueError, TypeError, AttributeError) as exc:
        raise ValidationError(field, "Malformed pagination cursor") from exc
    # Checked before the position, so a cursor of another sort reads as stale, not malformed.
    if issued_for != fingerprint:
        raise StaleCursorError(field)
    try:
        row_id = UUID(data["i"])
        value = _read_value(data[_VALUE_KEYS[value_type]], value_type)
    except (ValueError, KeyError, TypeError, AttributeError, OverflowError) as exc:
        raise ValidationError(field, "Malformed pagination cursor") from exc
    return KeysetCursor(value=value, row_id=row_id)


def _read_value[V: KeysetValue](raw: object, value_type: type[V]) -> V:
    # A client can re-encode a cursor by hand, so the position must also be a value
    # PostgreSQL accepts as a parameter; otherwise the refusal surfaces as a server error.
    if value_type is datetime:
        if not isinstance(raw, str):
            raise TypeError("timestamp position must be text")
        moment = datetime.fromisoformat(raw)
        if moment.utcoffset() is None:
            raise TypeError("timestamp position must carry an offset")
        # The driver binds timestamps in UTC; a moment the shift carries past year 1 or
        # 9999 overflows here instead of at bind time.
        return moment.astimezone(UTC)  # type: ignore[return-value]
    if isinstance(raw, bool) or not isinstance(raw, value_type):
        raise TypeError(f"position must be {value_type.__name__}")
    if isinstance(raw, int) and not _INT64_MIN <= raw <= _INT64_MAX:
        raise TypeError("number position is outside the 64-bit range")
    if isinstance(raw, str) and _NUL in raw:
        raise TypeError("text position holds a NUL character")
    return raw


def encode_time_cursor(moment: datetime, row_id: UUID) -> str:
    """Cursor for a page ordered by ``(moment, row_id)``.

    The row id breaks ties, so rows sharing a timestamp are neither repeated
    nor skipped across pages.
    """
    return encode_keyset_cursor(moment, row_id)


def decode_time_cursor(token: str, field: str = "page_token") -> tuple[datetime, UUID]:
    """Read a cursor back, reporting a tampered or stale one against ``field``."""
    cursor = decode_keyset_cursor(token, datetime, field=field)
    return cursor.value, cursor.row_id
