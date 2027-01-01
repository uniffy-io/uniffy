"""Ephemeral TURN credential minting, config resolution, and response wiring."""

import time
from uuid import UUID

import pytest
from uniffy_proto.calls.v1.calls_pb import IceTransportPolicy as _ProtoIceTransportPolicy
from uniffy_proto.calls.v1.calls_pb import JoinCallResponse

from uniffy.core.types import generate_id
from uniffy.domains.calls import config as calls_config
from uniffy.domains.calls.config import LiveKitConfigError, TurnConfig
from uniffy.domains.calls.handlers import _ice_fields
from uniffy.domains.calls.turn import _base62, mint_turn_credentials

TURN_URLS = (
    "turn:turnstaging.uniffy.io:3478?transport=udp",
    "turn:turnstaging.uniffy.io:3478?transport=tcp",
)


def _config(ttl: int = 86400) -> TurnConfig:
    return TurnConfig(
        server_urls=TURN_URLS,
        shared_secret="test-turn-shared-secret",
        credential_ttl_seconds=ttl,
    )


LIVEKIT_SECRET = "test-livekit-api-secret-of-32-chars"


@pytest.fixture
def turn_env(monkeypatch):
    """Set the TURN env and reset the module config cache around the test."""

    def apply(
        urls: str,
        secret: str = "test-turn-shared-secret",
        ttl: str | None = None,
        livekit_urls: str = "",
        livekit_secret: str = LIVEKIT_SECRET,
    ):
        monkeypatch.setattr(calls_config, "_turn_config", None)
        monkeypatch.setattr(calls_config, "_turn_config_loaded", False)
        monkeypatch.setenv("UNIFFY_TURN_URLS", urls)
        monkeypatch.setenv("UNIFFY_TURN_SHARED_SECRET", secret)
        monkeypatch.setenv("UNIFFY_LIVEKIT_TURN_URLS", livekit_urls)
        monkeypatch.setenv("UNIFFY_LIVEKIT_URL", "http://livekit:7880")
        monkeypatch.setenv("UNIFFY_LIVEKIT_API_KEY", "uniffy")
        monkeypatch.setenv("UNIFFY_LIVEKIT_API_SECRET", livekit_secret)
        if ttl is None:
            monkeypatch.delenv("UNIFFY_TURN_CREDENTIAL_TTL_SECONDS", raising=False)
        else:
            monkeypatch.setenv("UNIFFY_TURN_CREDENTIAL_TTL_SECONDS", ttl)

    yield apply
    calls_config._turn_config = None
    calls_config._turn_config_loaded = False


def test_hmac_vector_pins_wire_format(monkeypatch):
    # Pinned vector: base64(HMAC-SHA1("test-turn-shared-secret",
    # "1700000000:8f4d7c3a-2b1e-4f6a-9c8d-5e7f01234567")). A refactor that
    # changes the derivation breaks live TURN auth, so it must fail here first.
    monkeypatch.setattr(time, "time", lambda: 1700000000 - 600)
    creds = mint_turn_credentials(UUID("8f4d7c3a-2b1e-4f6a-9c8d-5e7f01234567"), _config(ttl=600))
    assert creds.username == "1700000000:8f4d7c3a-2b1e-4f6a-9c8d-5e7f01234567"
    assert creds.credential == "oyjjZ1FqhmBDnoehwGn4I07UeLM="


def test_single_credential_pair_covers_all_urls():
    creds = mint_turn_credentials(generate_id(), _config())
    assert creds.urls == TURN_URLS


def test_username_expiry_is_now_plus_ttl():
    user_id = generate_id()
    before = int(time.time())
    creds = mint_turn_credentials(user_id, _config(ttl=86400))
    after = int(time.time())
    expiry, _, embedded_user = creds.username.partition(":")
    assert embedded_user == str(user_id)
    assert before + 86400 <= int(expiry) <= after + 86400


def test_unset_urls_resolve_to_no_turn_config(turn_env):
    turn_env("")
    assert calls_config.get_turn_config() is None


def test_urls_without_secret_raise_typed_error(turn_env):
    turn_env("turn:host:3478", secret="")
    with pytest.raises(LiveKitConfigError):
        calls_config.get_turn_config()


def test_ttl_defaults_to_8h(turn_env):
    turn_env("turn:a:3478, turn:b:3478")
    config = calls_config.get_turn_config()
    assert config is not None
    assert config.credential_ttl_seconds == 28800
    assert config.server_urls == ("turn:a:3478", "turn:b:3478")


def test_malformed_ttl_raises_typed_error(turn_env):
    turn_env("turn:host:3478", ttl="8h")
    with pytest.raises(LiveKitConfigError):
        calls_config.get_turn_config()


def test_nonpositive_ttl_raises_typed_error(turn_env):
    turn_env("turn:host:3478", ttl="0")
    with pytest.raises(LiveKitConfigError):
        calls_config.get_turn_config()


def test_join_response_carries_ice_servers_when_turn_configured(turn_env):
    turn_env("turn:a:3478,turn:b:3478")
    user_id = generate_id()
    response = JoinCallResponse(livekit_token="tok", **_ice_fields(user_id))
    assert response.ice_transport_policy == _ProtoIceTransportPolicy.RELAY
    assert len(response.ice_servers) == 1
    server = response.ice_servers[0]
    assert list(server.urls) == ["turn:a:3478", "turn:b:3478"]
    assert server.username.endswith(f":{user_id}")
    assert server.credential


def test_join_response_has_no_ice_servers_in_direct_mode(turn_env):
    turn_env("")
    response = JoinCallResponse(livekit_token="tok", **_ice_fields(generate_id()))
    assert len(response.ice_servers) == 0
    assert response.ice_transport_policy == _ProtoIceTransportPolicy.UNSPECIFIED


@pytest.mark.parametrize(
    ("data", "encoded"),
    [
        ("7d1e", "eoP"),
        ("1eff3e", "e5feA"),
        ("007d001e", "eAgeBA"),
        ("ff7d00ff3e3efe", "e3Hf8PA99P"),
        ("ff3eff3efffe3e", "exff3nf7zfB"),
    ],
)
def test_base62_matches_the_library_of_livekit(data, encoded):
    # Made with github.com/jxskiss/base62 v1.1.0. The bytes end in the bit patterns that
    # take five bits instead of six.
    assert _base62(bytes.fromhex(data)) == encoded


def test_livekit_vector_pins_wire_format(monkeypatch):
    # LiveKit 1.14.1 accepts this format. A refactor that changes it breaks every call that
    # goes through the relay of LiveKit, so it must fail here first.
    monkeypatch.setattr(time, "time", lambda: 1700000000 - 600)
    config = TurnConfig(
        server_urls=TURN_URLS,
        shared_secret=LIVEKIT_SECRET,
        credential_ttl_seconds=600,
        livekit_api_key="uniffy",
    )
    creds = mint_turn_credentials(UUID("8f4d7c3a-2b1e-4f6a-9c8d-5e7f01234567"), config)
    assert creds.username == (
        "wADMwADMwAzNxw3N2UDNzITMwY2NlVTLkhzY50SY2YGNtUWMiJTLhNzY3QGNmhDfyzMzSzt6A"
    )
    assert creds.credential == "jACjmDQsIAirGHnEuejBEtiNlG95e5m9oPCUl1xPXWj"


def test_livekit_relay_signs_with_the_livekit_key(turn_env):
    turn_env("", secret="", livekit_urls="turn:a:443?transport=udp, turns:b:443?transport=tcp")
    config = calls_config.get_turn_config()
    assert config is not None
    assert config.server_urls == ("turn:a:443?transport=udp", "turns:b:443?transport=tcp")
    assert (config.livekit_api_key, config.shared_secret) == ("uniffy", LIVEKIT_SECRET)
    response = JoinCallResponse(livekit_token="tok", **_ice_fields(generate_id()))
    assert response.ice_transport_policy == _ProtoIceTransportPolicy.RELAY
    assert list(response.ice_servers[0].urls) == list(config.server_urls)


def test_livekit_relay_needs_livekit_settings(turn_env):
    turn_env("", livekit_urls="turn:a:443", livekit_secret="")
    with pytest.raises(LiveKitConfigError):
        calls_config.get_turn_config()


def test_two_relays_raise_typed_error(turn_env):
    turn_env("turn:a:3478", livekit_urls="turn:b:443")
    with pytest.raises(LiveKitConfigError, match="not both"):
        calls_config.get_turn_config()
