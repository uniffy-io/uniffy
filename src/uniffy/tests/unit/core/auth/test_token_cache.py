import time
from datetime import timedelta

import jwt
import pytest

from uniffy.core.auth import tokens
from uniffy.core.auth.verified_tokens import VerifiedTokenCache
from uniffy.core.types import generate_id

SECRET = "unit-test-secret-of-at-least-32-bytes-long-value"
OTHER_SECRET = "another-unit-test-secret-of-at-least-32-bytes"
LEEWAY = tokens.JWT_DECODE_LEEWAY.total_seconds()


@pytest.fixture(autouse=True)
def fresh_cache(monkeypatch):
    monkeypatch.setenv("UNIFFY_JWT_SECRET_KEY", SECRET)
    monkeypatch.delenv("UNIFFY_JWT_VERIFY_CACHE_SIZE", raising=False)
    tokens._verified_tokens.cache_clear()
    yield
    tokens._verified_tokens.cache_clear()


@pytest.fixture
def verifications(monkeypatch) -> list[str]:
    calls: list[str] = []
    real_decode = jwt.decode

    def counting_decode(token, *args, **kwargs):
        calls.append(token)
        return real_decode(token, *args, **kwargs)

    monkeypatch.setattr(tokens.jwt, "decode", counting_decode)
    return calls


def cached() -> VerifiedTokenCache:
    cache = tokens._verified_tokens()
    assert cache is not None
    return cache


def test_access_and_asset_tokens_verify_once(verifications):
    access = tokens.create_access_token(generate_id(), generate_id(), token_version=1)
    asset = tokens.create_asset_read_token(generate_id())
    first = tokens.decode_access_token(access)
    assert tokens.decode_access_token(access) == first
    assert tokens.decode_asset_read_token(asset) == tokens.decode_asset_read_token(asset)
    assert verifications == [access, asset]


def test_refresh_tokens_always_take_the_full_decode(verifications):
    refresh = tokens.create_refresh_token(generate_id(), token_version=1)
    tokens.decode_refresh_token(refresh)
    tokens.decode_refresh_token(refresh)
    assert verifications == [refresh, refresh]


def test_a_cached_access_token_is_still_refused_as_another_kind():
    access = tokens.create_access_token(generate_id(), token_version=1)
    tokens.decode_access_token(access)
    with pytest.raises(jwt.InvalidTokenError):
        tokens.decode_asset_read_token(access)
    with pytest.raises(jwt.InvalidTokenError):
        tokens.decode_refresh_token(access)


def test_a_tampered_signature_never_hits():
    access = tokens.create_access_token(generate_id(), token_version=1)
    tokens.decode_access_token(access)
    head, body, signature = access.split(".")
    # The last base64url character carries padding bits; the first carries only signature bits.
    flipped = ("A" if signature[0] != "A" else "B") + signature[1:]
    with pytest.raises(jwt.InvalidSignatureError):
        tokens.decode_access_token(f"{head}.{body}.{flipped}")


def test_a_secret_change_drops_every_verified_token(monkeypatch):
    access = tokens.create_access_token(generate_id(), token_version=1)
    tokens.decode_access_token(access)
    monkeypatch.setenv("UNIFFY_JWT_SECRET_KEY", OTHER_SECRET)
    with pytest.raises(jwt.InvalidSignatureError):
        tokens.decode_access_token(access)
    assert len(cached()) == 0


def test_returned_claims_cannot_change_what_later_callers_see():
    access = tokens.create_access_token(generate_id(), token_version=1)
    claims = tokens.decode_access_token(access)
    original = dict(claims)
    claims["sub"] = str(generate_id())
    claims["tkv"] = 99
    assert tokens.decode_access_token(access) == original


def test_invalid_tokens_are_never_stored():
    user_id = generate_id()
    rejected = [
        "not-a-token",
        tokens.create_access_token(user_id, expires_delta=timedelta(minutes=-10)),
        tokens.create_refresh_token(user_id),
        jwt.encode({"sub": str(user_id), "type": "access"}, OTHER_SECRET, algorithm="HS256"),
    ]
    for token in rejected:
        with pytest.raises(jwt.InvalidTokenError):
            tokens.decode_access_token(token)
    assert len(cached()) == 0


def test_zero_size_verifies_every_call(monkeypatch, verifications):
    monkeypatch.setenv("UNIFFY_JWT_VERIFY_CACHE_SIZE", "0")
    tokens._verified_tokens.cache_clear()
    access = tokens.create_access_token(generate_id(), token_version=1)
    tokens.decode_access_token(access)
    tokens.decode_access_token(access)
    assert tokens._verified_tokens() is None
    assert len(verifications) == 2


@pytest.mark.parametrize(("age", "accepted"), [(LEEWAY - 1, True), (LEEWAY + 1, False)])
def test_expiry_on_a_hit_matches_pyjwt(age, accepted):
    payload = {"sub": "user", "type": "access", "exp": int(time.time() - age)}
    token = jwt.encode(payload, SECRET, algorithm="HS256")
    if accepted:
        jwt.decode(token, SECRET, algorithms=["HS256"], leeway=tokens.JWT_DECODE_LEEWAY)
    else:
        with pytest.raises(jwt.ExpiredSignatureError):
            jwt.decode(token, SECRET, algorithms=["HS256"], leeway=tokens.JWT_DECODE_LEEWAY)

    cache = VerifiedTokenCache(10)
    cache.put("access", token, SECRET, payload)
    if accepted:
        assert cache.get("access", token, SECRET, LEEWAY) == payload
    else:
        with pytest.raises(jwt.ExpiredSignatureError):
            cache.get("access", token, SECRET, LEEWAY)
        assert len(cache) == 0


def test_the_expiry_boundary_uses_pyjwts_comparison():
    now = [1000.0]
    cache = VerifiedTokenCache(10, clock=lambda: now[0])
    cache.put("access", "token", SECRET, {"type": "access", "exp": 1000})
    now[0] = 1000 + LEEWAY - 0.001
    assert cache.get("access", "token", SECRET, LEEWAY) is not None
    now[0] = 1000 + LEEWAY
    with pytest.raises(jwt.ExpiredSignatureError):
        cache.get("access", "token", SECRET, LEEWAY)


@pytest.mark.parametrize("claim", ["iat", "nbf"])
def test_a_clock_moved_back_past_the_leeway_refuses_like_pyjwt(claim):
    now = [5000.0]
    cache = VerifiedTokenCache(10, clock=lambda: now[0])
    cache.put("access", "token", SECRET, {"type": "access", claim: 5000, "exp": 9000})
    now[0] = 5000 - LEEWAY - 1
    with pytest.raises(jwt.ImmatureSignatureError):
        cache.get("access", "token", SECRET, LEEWAY)


def test_the_least_recently_used_token_is_dropped_at_capacity():
    cache = VerifiedTokenCache(2)
    for token in ("a", "b"):
        cache.put("access", token, SECRET, {"type": "access"})
    assert cache.get("access", "a", SECRET, LEEWAY) is not None
    cache.put("access", "c", SECRET, {"type": "access"})
    assert cache.get("access", "b", SECRET, LEEWAY) is None
    assert cache.get("access", "a", SECRET, LEEWAY) is not None
    assert cache.get("access", "c", SECRET, LEEWAY) is not None
