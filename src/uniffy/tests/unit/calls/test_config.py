"""What the deployment must supply before calls will run."""

import pytest

from uniffy.domains.calls.config import LiveKitConfig, LiveKitConfigError

REAL_SECRET = "9f2c41ab7d0e5386c1b4a97f2e6d085b3c7a1f49e2d86b05a7c3f194e60d2b8a"


@pytest.fixture
def livekit_env(monkeypatch):
    def apply(secret: str):
        monkeypatch.setenv("UNIFFY_LIVEKIT_URL", "http://livekit:7880")
        monkeypatch.setenv("UNIFFY_LIVEKIT_API_KEY", "devkey")
        monkeypatch.setenv("UNIFFY_LIVEKIT_API_SECRET", secret)

    return apply


class TestTheSigningSecret:
    def test_a_generated_secret_is_accepted(self, livekit_env) -> None:
        livekit_env(REAL_SECRET)

        assert LiveKitConfig.from_env().api_secret == REAL_SECRET

    def test_published_placeholder_is_refused(self, livekit_env) -> None:
        livekit_env("devsecret-change-me-in-prod-32chars-min")

        with pytest.raises(LiveKitConfigError, match="placeholder"):
            LiveKitConfig.from_env()

    def test_short_secret_is_refused(self, livekit_env) -> None:
        livekit_env("a" * 31)

        with pytest.raises(LiveKitConfigError, match="32 characters"):
            LiveKitConfig.from_env()

    def test_a_secret_at_the_length_floor_is_accepted(self, livekit_env) -> None:
        livekit_env("b" * 32)

        assert LiveKitConfig.from_env().api_secret == "b" * 32

    def test_an_absent_secret_still_reports_what_is_missing(self, livekit_env) -> None:
        livekit_env("")

        with pytest.raises(LiveKitConfigError, match="required"):
            LiveKitConfig.from_env()
