"""Keyset cursors: typed positions, query fingerprints, and refusal of anything else."""

import base64
from datetime import UTC, datetime, timedelta, timezone

import pytest

from uniffy.core.errors import StaleCursorError, ValidationError
from uniffy.core.json_codec import dumps_bytes
from uniffy.core.pagination import (
    KeysetCursor,
    decode_keyset_cursor,
    decode_time_cursor,
    encode_keyset_cursor,
    encode_time_cursor,
)
from uniffy.core.types import generate_id

MOMENT = datetime(2026, 12, 13, 9, 30, 15, 123456, tzinfo=UTC)


def _token(payload: object) -> str:
    return base64.urlsafe_b64encode(dumps_bytes(payload)).decode("ascii").rstrip("=")


@pytest.mark.parametrize(
    "value", [MOMENT, "quarterly report.pdf", 0, 9_000_000_000, 2**63 - 1, -(2**63)]
)
def test_every_position_type_round_trips_with_its_fingerprint(value) -> None:
    row_id = generate_id()
    token = encode_keyset_cursor(value, row_id, "shape-a")

    cursor = decode_keyset_cursor(token, type(value), fingerprint="shape-a")

    assert cursor == KeysetCursor(value=value, row_id=row_id)
    assert type(cursor.value) is type(value)


def test_a_cursor_from_another_query_shape_is_stale() -> None:
    token = encode_keyset_cursor("alpha", generate_id(), "shape-a")

    with pytest.raises(StaleCursorError, match="different query") as refused:
        decode_keyset_cursor(token, str, fingerprint="shape-b")

    assert refused.value.field == "cursor"


def test_a_cursor_from_another_sort_is_stale_before_its_position_is_read() -> None:
    token = encode_keyset_cursor(MOMENT, generate_id(), "by-time")

    with pytest.raises(StaleCursorError):
        decode_keyset_cursor(token, int, fingerprint="by-size")


def test_a_position_in_another_zone_reads_back_in_utc() -> None:
    shifted = datetime(2026, 12, 13, 14, 30, tzinfo=timezone(timedelta(hours=5)))

    cursor = decode_keyset_cursor(encode_keyset_cursor(shifted, generate_id()), datetime)

    assert cursor.value == shifted
    assert cursor.value.utcoffset() == timedelta(0)


def test_a_fingerprinted_cursor_is_refused_where_none_is_expected() -> None:
    token = encode_keyset_cursor(MOMENT, generate_id(), "shape-a")

    with pytest.raises(ValidationError):
        decode_time_cursor(token)


def test_a_position_of_another_type_is_refused() -> None:
    token = encode_keyset_cursor("2026-12-13T09:30:15+00:00", generate_id(), "shape-a")

    with pytest.raises(ValidationError, match="Malformed"):
        decode_keyset_cursor(token, datetime, fingerprint="shape-a")


@pytest.mark.parametrize(
    ("token", "value_type"),
    [
        ("not-a-real-cursor", str),
        ("", str),
        ("ünïcode", str),
        (_token(["a", "list"]), str),
        (_token({"s": "alpha"}), str),
        (_token({"s": "alpha", "i": "not-a-uuid"}), str),
        (_token({"t": 1700000000, "i": str(generate_id())}), datetime),
        (_token({"n": True, "i": str(generate_id())}), int),
        (_token({"n": "12", "i": str(generate_id())}), int),
        (_token({"n": 2**63, "i": str(generate_id())}), int),
        (_token({"n": 2**64 - 1, "i": str(generate_id())}), int),
        (_token({"s": "a\x00b", "i": str(generate_id())}), str),
        (_token({"t": "2026-12-13T09:30:15", "i": str(generate_id())}), datetime),
        (_token({"t": "0001-01-01T00:00:00+05:00", "i": str(generate_id())}), datetime),
        (_token({"t": "9999-12-31T23:00:00-05:00", "i": str(generate_id())}), datetime),
    ],
    ids=[
        "not-base64-json",
        "empty",
        "non-ascii",
        "not-an-object",
        "no-row-id",
        "bad-row-id",
        "timestamp-not-text",
        "boolean-size",
        "text-size",
        "size-above-int64",
        "size-at-uint64-max",
        "nul-in-text",
        "timestamp-without-offset",
        "early-offset",
        "late-offset",
    ],
)
def test_garbage_is_a_validation_error_on_the_named_field(token: str, value_type: type) -> None:
    with pytest.raises(ValidationError) as refused:
        decode_keyset_cursor(token, value_type, field="cursor")

    assert refused.value.field == "cursor"


def test_a_boolean_is_not_a_size_position() -> None:
    with pytest.raises(TypeError):
        encode_keyset_cursor(True, generate_id())


def test_time_cursors_are_keyset_cursors_without_a_fingerprint() -> None:
    row_id = generate_id()

    assert encode_time_cursor(MOMENT, row_id) == encode_keyset_cursor(MOMENT, row_id)
    assert decode_time_cursor(encode_time_cursor(MOMENT, row_id)) == (MOMENT, row_id)


def test_time_cursors_report_against_the_page_token_field_by_default() -> None:
    with pytest.raises(ValidationError) as refused:
        decode_time_cursor("garbage")

    assert refused.value.field == "page_token"


@pytest.mark.parametrize(
    "token",
    ["not-a-real-cursor", _token({"t": "0001-01-01T00:00:00+05:00", "i": str(generate_id())})],
    ids=["garbage", "early-offset"],
)
def test_a_malformed_cursor_is_not_reported_as_stale(token: str) -> None:
    with pytest.raises(ValidationError) as refused:
        decode_keyset_cursor(token, datetime)

    assert not isinstance(refused.value, StaleCursorError)
