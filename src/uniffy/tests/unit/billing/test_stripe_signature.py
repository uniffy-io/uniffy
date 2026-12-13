"""Only a body signed with the endpoint secret, inside the replay window, is accepted."""

import hashlib
import hmac

import pytest

from uniffy.domains.billing.stripe import verify_signature
from uniffy.tests.billing_settings import TEST_WEBHOOK_SECRET

NOW = 1_800_000_000
BODY = b'{"id":"evt_1","type":"invoice.paid","data":{"object":{"id":"in_1"}}}'


def _sign(body: bytes, timestamp: int, secret: str = TEST_WEBHOOK_SECRET) -> str:
    signed = f"{timestamp}.".encode() + body
    return hmac.new(secret.encode(), signed, hashlib.sha256).hexdigest()


def _header(timestamp: int, *signatures: str) -> str:
    return ",".join([f"t={timestamp}", *(f"v1={signature}" for signature in signatures)])


def _verify(header: str | None, body: bytes = BODY, now: float = NOW) -> bool:
    return verify_signature(body, header, TEST_WEBHOOK_SECRET, now=now)


def test_a_valid_signature_is_accepted() -> None:
    assert _verify(_header(NOW, _sign(BODY, NOW))) is True


def test_a_signature_under_another_secret_is_refused() -> None:
    assert _verify(_header(NOW, _sign(BODY, NOW, secret="whsec_someone_else"))) is False


def test_a_changed_body_is_refused() -> None:
    header = _header(NOW, _sign(BODY, NOW))

    assert _verify(header, body=BODY.replace(b"in_1", b"in_2")) is False


@pytest.mark.parametrize("skew", [-301, 301])
def test_a_timestamp_outside_the_window_is_refused(skew: int) -> None:
    signed_at = NOW + skew

    assert _verify(_header(signed_at, _sign(BODY, signed_at))) is False


def test_a_timestamp_inside_the_window_is_accepted() -> None:
    signed_at = NOW - 299

    assert _verify(_header(signed_at, _sign(BODY, signed_at))) is True


def test_any_matching_v1_entry_is_enough_while_a_secret_rolls() -> None:
    stale = _sign(BODY, NOW, secret="whsec_previous_secret")
    header = f"{_header(NOW, stale, _sign(BODY, NOW))},v0={'0' * 64}"

    assert _verify(header) is True


def test_a_v0_entry_alone_does_not_count() -> None:
    assert _verify(f"t={NOW},v0={_sign(BODY, NOW)}") is False


@pytest.mark.parametrize(
    "header",
    [
        None,
        "",
        "garbage",
        f"v1={'0' * 64}",
        f"t={NOW}",
        f"t=soon,v1={'0' * 64}",
        f"t=-{NOW},v1={'0' * 64}",
        f"t={NOW},v1=",
        f"t={NOW},v1=café",
        ",,,=,t,v1",
        f"t=²,v1={'0' * 64}",
        f"t={'1' * 4301},v1={'0' * 64}",
        f"t={'0' * 11}{NOW},v1={'0' * 64}",
        f"t=,v1={'0' * 64}",
    ],
)
def test_a_malformed_header_is_refused_without_raising(header: str | None) -> None:
    assert _verify(header) is False


def test_an_empty_secret_never_verifies() -> None:
    header = _header(NOW, _sign(BODY, NOW, secret=""))

    assert verify_signature(BODY, header, "", now=NOW) is False
