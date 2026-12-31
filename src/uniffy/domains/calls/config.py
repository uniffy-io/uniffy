"""LiveKit connection settings resolved from env."""

import os
from dataclasses import dataclass

from uniffy.core.models.calls import ScreenShareQuality


class LiveKitConfigError(RuntimeError):
    pass


# Public credentials remain unsafe regardless of length.
_PUBLISHED_SECRET = "devsecret-change-me-in-prod-32chars-min"
_MIN_SECRET_LENGTH = 32


def default_screen_share_quality() -> ScreenShareQuality:
    """Default quality policy for Uniffy clients in channel and group calls."""
    raw = os.getenv("CALLS_DEFAULT_SCREEN_SHARE_QUALITY", "BALANCED").strip().upper()
    try:
        return ScreenShareQuality[raw]
    except KeyError:
        return ScreenShareQuality.BALANCED


@dataclass(frozen=True)
class LiveKitConfig:
    host: str
    api_key: str
    api_secret: str
    # Either a path resolved client-side against window.location (same-origin
    # edge route, e.g. "/livekit") or an absolute ws(s):// split-origin override.
    ws_url: str

    @classmethod
    def from_env(cls) -> LiveKitConfig:
        host = os.getenv("LIVEKIT_HOST", "").rstrip("/")
        api_key = os.getenv("LIVEKIT_API_KEY", "")
        api_secret = os.getenv("LIVEKIT_API_SECRET", "")
        ws_url = os.getenv("LIVEKIT_WS_URL", "/livekit")
        if not host or not api_key or not api_secret:
            raise LiveKitConfigError(
                "LIVEKIT_HOST, LIVEKIT_API_KEY and LIVEKIT_API_SECRET are required"
            )
        _validate_api_secret(api_secret)
        return cls(host=host, api_key=api_key, api_secret=api_secret, ws_url=ws_url)


def _validate_api_secret(api_secret: str) -> None:
    if api_secret == _PUBLISHED_SECRET:
        raise LiveKitConfigError(
            "LIVEKIT_API_SECRET matches a published placeholder. "
            "Generate one with `openssl rand -hex 32` and set it on "
            "the backend and the LiveKit server together."
        )
    if len(api_secret) < _MIN_SECRET_LENGTH:
        raise LiveKitConfigError(
            f"LIVEKIT_API_SECRET must be at least {_MIN_SECRET_LENGTH} characters. "
            "Generate one with `openssl rand -hex 32` and set it on the backend and "
            "the LiveKit server together."
        )


@dataclass(frozen=True)
class TurnConfig:
    """The relay clients must use. Direct-media deployments have none."""

    server_urls: tuple[str, ...]
    shared_secret: str
    credential_ttl_seconds: int
    # Set when LiveKit itself is the relay. Its logins name the API key they are signed with.
    livekit_api_key: str | None = None

    @classmethod
    def from_env(cls) -> TurnConfig | None:
        urls = _turn_urls("TURN_SERVER_URLS")
        livekit_urls = _turn_urls("LIVEKIT_TURN_URLS")
        if urls and livekit_urls:
            raise LiveKitConfigError("Set TURN_SERVER_URLS or LIVEKIT_TURN_URLS, not both")
        livekit_api_key = None
        if livekit_urls:
            livekit = LiveKitConfig.from_env()
            urls, shared_secret = livekit_urls, livekit.api_secret
            livekit_api_key = livekit.api_key
        elif urls:
            shared_secret = os.getenv("TURN_SHARED_SECRET", "")
            if not shared_secret:
                raise LiveKitConfigError(
                    "TURN_SHARED_SECRET is required when TURN_SERVER_URLS is set"
                )
        else:
            return None
        try:
            ttl = int(os.getenv("TURN_CREDENTIAL_TTL_SECONDS", "28800"))
        except ValueError as exc:
            raise LiveKitConfigError(
                "TURN_CREDENTIAL_TTL_SECONDS must be an integer number of seconds"
            ) from exc
        if ttl <= 0:
            raise LiveKitConfigError("TURN_CREDENTIAL_TTL_SECONDS must be positive")
        return cls(
            server_urls=urls,
            shared_secret=shared_secret,
            credential_ttl_seconds=ttl,
            livekit_api_key=livekit_api_key,
        )


def _turn_urls(name: str) -> tuple[str, ...]:
    return tuple(url.strip() for url in os.getenv(name, "").split(",") if url.strip())


_config: LiveKitConfig | None = None
_turn_config: TurnConfig | None = None
_turn_config_loaded = False


def get_livekit_config() -> LiveKitConfig:
    global _config
    if _config is None:
        _config = LiveKitConfig.from_env()
    return _config


def get_turn_config() -> TurnConfig | None:
    global _turn_config, _turn_config_loaded
    if not _turn_config_loaded:
        _turn_config = TurnConfig.from_env()
        _turn_config_loaded = True
    return _turn_config
