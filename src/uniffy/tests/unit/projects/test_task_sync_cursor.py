"""A sync cursor reads back only for whom it was issued; anything else asks the client to restart."""

import base64

import pytest

from uniffy.core.json_codec import dumps_bytes
from uniffy.core.types import generate_id
from uniffy.domains.projects.tasks.sync import (
    CURSOR_LIFETIME,
    REMOVAL_RETENTION,
    SyncCursor,
    SyncMode,
    SyncStart,
)

BINDING = "someone in some project"
ROW = generate_id()


def _token(payload: object) -> str:
    return base64.urlsafe_b64encode(dumps_bytes(payload)).decode()


VALID = {"f": BINDING, "m": "d", "x": 7, "i": str(ROW), "t": 100}


@pytest.mark.parametrize("following", [None, SyncStart(9, 120)])
@pytest.mark.parametrize("mode", list(SyncMode))
def test_a_cursor_reads_back_as_it_was_written(mode, following) -> None:
    cursor = SyncCursor(mode, 7, ROW, 100, following)
    assert SyncCursor.decode(cursor.encode(BINDING), BINDING) == cursor


def test_a_cursor_of_someone_else_does_not_read() -> None:
    assert SyncCursor.decode(_token(VALID), BINDING) is not None
    assert SyncCursor.decode(_token(VALID), "someone else") is None


@pytest.mark.parametrize(
    "token",
    [
        "%%%",
        "é",
        "e30",
        _token([]),
        _token(None),
        _token("text"),
        *(_token({key: value for key, value in VALID.items() if key != gone}) for gone in VALID),
        _token(VALID | {"x": "7"}),
        _token(VALID | {"x": True}),
        _token(VALID | {"x": -1}),
        _token(VALID | {"x": 2**63}),
        _token(VALID | {"t": 1.5}),
        _token(VALID | {"i": "row"}),
        _token(VALID | {"i": 5}),
        _token(VALID | {"m": "x"}),
        _token(VALID | {"n": 5}),
        _token(VALID | {"n": [1]}),
        _token(VALID | {"n": [1, 2, 3]}),
    ],
)
def test_a_broken_cursor_reads_as_none(token) -> None:
    assert SyncCursor.decode(token, BINDING) is None


def test_a_removal_outlives_the_oldest_cursor() -> None:
    """A removal can commit long after its transaction stamped it."""
    assert REMOVAL_RETENTION > CURSOR_LIFETIME
