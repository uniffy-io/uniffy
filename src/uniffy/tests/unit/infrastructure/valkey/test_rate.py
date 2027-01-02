import pytest
from loguru import logger

from uniffy.infrastructure.valkey import rate


class Unreachable:
    def pipeline(self, *, transaction: bool) -> None:
        raise ConnectionError("unavailable")


@pytest.fixture
def unreachable(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(rate, "get_ops_client", Unreachable)


async def test_missing_ops_client_returns_unavailable(monkeypatch) -> None:
    monkeypatch.setattr(rate, "get_ops_client", lambda: None)

    assert await rate.increment_window("rl:test", 60) is None
    assert await rate.read_window("rl:test", 60) is None


async def test_transport_error_returns_unavailable(unreachable) -> None:
    assert await rate.increment_window("rl:test", 60) is None
    assert await rate.read_window("rl:test", 60) is None


@pytest.mark.parametrize(
    ("key", "bucket"),
    [
        ("rl:auth:login:email:5f2a", "rl:auth:login:email"),
        ("rl:auth:login:ip:203.0.113.7", "rl:auth:login:ip"),
        ("mfa:verify:ip:2001:db8::7", "mfa:verify:ip"),
    ],
)
async def test_a_failure_is_logged_without_the_address_or_account(
    unreachable, key: str, bucket: str
) -> None:
    records: list[dict] = []
    sink = logger.add(lambda message: records.append(message.record["extra"]), level="WARNING")
    try:
        await rate.increment_window(key, 60)
    finally:
        logger.remove(sink)

    assert [record["bucket"] for record in records] == [bucket]
