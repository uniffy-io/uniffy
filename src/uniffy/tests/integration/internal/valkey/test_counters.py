"""Counters on the live server: every count has an end, and no hit moves one that is set."""

import asyncio
from collections.abc import AsyncIterator

import pytest

from uniffy.core.errors import RateLimitExceededError
from uniffy.core.mail import rate_limit as mail_rate_limit
from uniffy.core.mail.errors import MailRateLimitedError
from uniffy.core.rate_limit import check_rate_limit
from uniffy.core.types import generate_id
from uniffy.domains.auth.mfa.limits import (
    RateLimitVerdict,
    is_verify_locked,
    record_verify_attempt,
)
from uniffy.infrastructure.valkey.ops import close_ops_client, init_ops_client
from uniffy.infrastructure.valkey.rate import count_hit, increment_window, read_window
from uniffy.tests.integration.internal.valkey.conftest import Lab

NO_END = -1
NO_KEY = -2
WINDOW = 600
# What is left of a window that opened a while ago.
LEFT = 200
MFA_WINDOW = 15 * 60


@pytest.fixture(autouse=True)
async def ops_client(lab: Lab) -> AsyncIterator[None]:
    await close_ops_client()
    await init_ops_client()
    yield
    await close_ops_client()
    async for key in lab.observer.scan_iter(match=f"{lab.prefix}:*"):
        await lab.observer.delete(key)


async def test_the_first_hit_opens_the_window(lab: Lab) -> None:
    assert await increment_window(lab.name("hits"), WINDOW) == (1, WINDOW)


async def test_further_hits_keep_the_end_of_the_window(lab: Lab) -> None:
    key = lab.name("hits")
    await lab.observer.set(key, 3, ex=LEFT)

    counts = [await increment_window(key, WINDOW) for _ in range(3)]

    assert [count for count, _ in counts] == [4, 5, 6]
    assert all(left <= LEFT for _, left in counts)
    assert 0 < await lab.observer.ttl(key) <= LEFT


async def test_a_hit_gives_a_count_without_an_end_one_window(lab: Lab) -> None:
    key = lab.name("hits")
    await lab.observer.set(key, 79)
    assert await lab.observer.ttl(key) == NO_END

    assert await increment_window(key, LEFT) == (80, LEFT)
    # A second hit with a longer window shows that the end now stays.
    count, left = await increment_window(key, WINDOW)

    assert count == 81
    assert left <= LEFT


async def test_a_blocked_caller_is_let_in_after_the_window_of_a_healed_count(lab: Lab) -> None:
    key = lab.name("hits")
    await lab.observer.set(key, 79)

    async def send() -> None:
        await check_rate_limit(key=key, limit=60, window_seconds=1)

    with pytest.raises(RateLimitExceededError):
        await send()
    async with asyncio.timeout(20):
        while await lab.observer.exists(key):
            await asyncio.sleep(0.05)

    await send()


async def test_reading_heals_a_count_and_never_moves_an_end(lab: Lab) -> None:
    stuck, running, missing = lab.name("stuck"), lab.name("running"), lab.name("missing")
    await lab.observer.set(stuck, 5)
    await lab.observer.set(running, 4, ex=LEFT)

    counts = [await read_window(key, WINDOW) for key in (stuck, running, missing)]

    assert counts == [5, 4, 0]
    assert LEFT < await lab.observer.ttl(stuck) <= WINDOW
    assert 0 < await lab.observer.ttl(running) <= LEFT
    assert await lab.observer.ttl(missing) == NO_KEY


async def test_a_renewing_hit_starts_the_window_again(lab: Lab) -> None:
    key = lab.name("failures")
    await lab.observer.set(key, 2, ex=LEFT)

    assert await count_hit(lab.observer, key, WINDOW, renew=True) == (3, WINDOW)


async def test_a_hit_cut_off_at_any_point_leaves_no_count_without_an_end(lab: Lab) -> None:
    keys = [lab.name(f"hits:{turns}") for turns in range(400)]
    for turns, key in enumerate(keys):
        hit = asyncio.create_task(increment_window(key, WINDOW))
        for _ in range(turns):
            await asyncio.sleep(0)
        hit.cancel()
        await asyncio.wait([hit])

    assert NO_END not in [await lab.observer.ttl(key) for key in keys]


async def test_an_mfa_lock_without_an_end_gets_one_while_it_refuses(lab: Lab) -> None:
    user_id, ip = generate_id(), lab.prefix
    user_key, ip_key = f"mfa:verify:user:{user_id}", f"mfa:verify:ip:{ip}"
    await lab.observer.mset({user_key: 5, ip_key: 20})
    try:
        lock = await is_verify_locked(user_id, ip)

        assert (lock.user_locked, lock.ip_locked) == (True, True)
        for key in (user_key, ip_key):
            assert MFA_WINDOW - 60 < await lab.observer.ttl(key) <= MFA_WINDOW
    finally:
        await lab.observer.delete(user_key, ip_key)


async def test_failed_mfa_codes_lock_for_the_rest_of_the_first_window(lab: Lab) -> None:
    user_id = generate_id()
    key = f"mfa:verify:user:{user_id}"
    try:
        verdicts = [await record_verify_attempt(user_id, None, success=False)]
        await lab.observer.expire(key, LEFT)
        verdicts += [await record_verify_attempt(user_id, None, success=False) for _ in range(4)]
        locks = [await is_verify_locked(user_id, None) for _ in range(3)]

        assert verdicts == [RateLimitVerdict.OK] * 4 + [RateLimitVerdict.LOCKED_USER]
        assert all(lock.user_locked for lock in locks)
        assert int(await lab.observer.get(key)) == 5
        assert 0 < await lab.observer.ttl(key) <= LEFT
    finally:
        await lab.observer.delete(key)


async def test_mail_over_the_limit_is_refused_and_its_count_ends(
    lab: Lab, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(mail_rate_limit, "_window", lambda: 7)
    key = f"mail:rate:{lab.prefix}:7"
    try:
        await mail_rate_limit.check_send_rate_limit(lab.prefix, 1)
        with pytest.raises(MailRateLimitedError):
            await mail_rate_limit.check_send_rate_limit(lab.prefix, 1)

        assert int(await lab.observer.get(key)) == 2
        assert 0 < await lab.observer.ttl(key) <= 120
    finally:
        await lab.observer.delete(key)
