from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
import pytest_asyncio

from uniffy.domains.billing.config import (
    API_KEY_ENV,
    FREE_ORGS_PER_USER_ENV,
    PORTAL_CONFIGURATION_ENV,
    TAX_MODE_ENV,
    WEBHOOK_SECRET_ENV,
    reset_billing_config,
)
from uniffy.tests.billing_settings import TEST_API_KEY, TEST_WEBHOOK_SECRET
from uniffy.tests.video import make_videos


@pytest_asyncio.fixture(scope="session", loop_scope="session")
async def video_samples(tmp_path_factory: pytest.TempPathFactory) -> Path:
    return await make_videos(tmp_path_factory.mktemp("videos"))


@pytest.fixture(autouse=True)
def billing_unconfigured(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Every case starts self hosted. The app factory import and the integration tier load the
    repo .env, whose Stripe keys would otherwise turn billing on in tests that never asked for it;
    a billing test opts in through `enable_billing` or `billing_on`.
    """
    for name in (
        API_KEY_ENV,
        WEBHOOK_SECRET_ENV,
        TAX_MODE_ENV,
        PORTAL_CONFIGURATION_ENV,
        FREE_ORGS_PER_USER_ENV,
    ):
        monkeypatch.delenv(name, raising=False)
    reset_billing_config()
    yield
    reset_billing_config()


@pytest.fixture
def enable_billing(monkeypatch: pytest.MonkeyPatch) -> Callable[..., None]:
    """Turns billing on for one case, from the point the case calls it; keyword arguments set
    further variables such as UNIFFY_STRIPE_TAX_MODE.
    """

    def enable(**extra: str) -> None:
        monkeypatch.setenv(API_KEY_ENV, TEST_API_KEY)
        monkeypatch.setenv(WEBHOOK_SECRET_ENV, TEST_WEBHOOK_SECRET)
        for name, value in extra.items():
            monkeypatch.setenv(name, value)
        reset_billing_config()

    return enable


@pytest.fixture
def billing_on(enable_billing: Callable[..., None]) -> None:
    """Billing on for the whole case, for modules that mark every case with it."""
    enable_billing()
