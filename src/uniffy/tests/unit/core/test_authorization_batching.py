import asyncio

import pytest

from uniffy.core.auth.permissions import batching
from uniffy.core.auth.permissions.batching import FreshAudience
from uniffy.core.types import generate_id


async def test_recipients_share_only_a_read_that_has_not_started() -> None:
    started, release = asyncio.Event(), asyncio.Event()
    calls = []
    allowed = True

    async def resolve(key, actors):
        calls.append((key, actors))
        result = dict.fromkeys(actors, allowed)
        started.set()
        await release.wait()
        return result

    batcher = FreshAudience(resolve)
    actors = [generate_id() for _ in range(20)]
    first = asyncio.gather(*(batcher.check("doc", actor) for actor in actors))
    await started.wait()
    allowed = False
    second = asyncio.create_task(batcher.check("doc", actors[0]))
    release.set()
    assert all(await first)
    assert await second is False
    assert len(calls) == 2
    assert calls[0][1] == actors
    assert await batcher.check("doc", actors[0]) is False
    assert len(calls) == 3


async def test_bounded_batches_survive_cancelled_recipients_and_database_failures() -> None:
    sizes = []
    fail = True

    async def resolve(key, actors):
        sizes.append(len(actors))
        if fail:
            raise OSError("database unavailable")
        return dict.fromkeys(actors, True)

    batcher = FreshAudience(resolve)
    actors = [generate_id() for _ in range(1000)]
    tasks = [asyncio.create_task(batcher.check("doc", actor)) for actor in actors]
    tasks[0].cancel()
    results = await asyncio.gather(*tasks, return_exceptions=True)
    assert isinstance(results[0], asyncio.CancelledError)
    assert all(isinstance(result, OSError) for result in results[1:])
    assert max(sizes) <= 256
    assert len(sizes) == 4
    fail = False
    assert await batcher.check("doc", actors[0]) is True


async def test_backpressure_bounds_database_concurrency_and_releases_queue(monkeypatch) -> None:
    monkeypatch.setattr(batching, "MAX_PENDING_RECIPIENTS", 16)
    monkeypatch.setattr(batching, "MAX_CONCURRENT_BATCHES", 2)
    release = asyncio.Event()
    started = asyncio.Event()
    active = 0
    peak = 0

    async def resolve(key, actors):
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        if active == 2:
            started.set()
        await release.wait()
        active -= 1
        return dict.fromkeys(actors, True)

    batcher = FreshAudience(resolve)
    actor = generate_id()
    tasks = [asyncio.create_task(batcher.check(str(i), actor)) for i in range(16)]
    await started.wait()
    with pytest.raises(RuntimeError, match="queue full"):
        await batcher.check("overflow", actor)
    release.set()
    assert all(await asyncio.gather(*tasks))
    assert peak == 2
    assert await batcher.check("recovered", actor)


async def test_recipients_that_wake_up_during_a_read_share_the_next_one() -> None:
    reads: list[int] = []
    everyone_is_awake = asyncio.Event()

    async def resolve(_key, actors):
        reads.append(len(actors))
        answer = len(reads)
        await everyone_is_awake.wait()
        return dict.fromkeys(actors, answer)

    batcher = FreshAudience(resolve, one_read_per_key=True)
    streams = []
    for _ in range(100):
        streams.append(asyncio.create_task(batcher.check("event", generate_id())))
        # Two turns of the loop: this stream joins, and a read that may start does start.
        await asyncio.sleep(0)
        await asyncio.sleep(0)
    everyone_is_awake.set()
    answers = await asyncio.gather(*streams)

    assert reads == [1, 99]
    # Whoever arrived after the first read began was answered by the second.
    assert answers == [1, *[2] * 99]


async def test_waiting_behind_a_read_neither_blocks_other_keys_nor_inherits_its_failure() -> None:
    started: list[str] = []
    release = asyncio.Event()

    async def resolve(key, actors):
        started.append(key)
        if len(started) == 1:
            await release.wait()
            raise OSError("database unavailable")
        return dict.fromkeys(actors, True)

    batcher = FreshAudience(resolve, one_read_per_key=True)
    actor = generate_id()
    failing = asyncio.create_task(batcher.check("event", actor))
    while not started:
        await asyncio.sleep(0)
    behind = asyncio.create_task(batcher.check("event", actor))
    assert await batcher.check("other", actor) is True
    assert started == ["event", "other"]

    release.set()
    with pytest.raises(OSError, match="unavailable"):
        await failing
    assert await behind is True
    assert started == ["event", "other", "event"]


async def test_streams_that_leave_neither_stop_a_read_nor_strand_the_ones_behind_it() -> None:
    reads: list[int] = []
    started, release = asyncio.Event(), asyncio.Event()

    async def resolve(_key, actors):
        reads.append(len(actors))
        started.set()
        await release.wait()
        return dict.fromkeys(actors, True)

    batcher = FreshAudience(resolve, one_read_per_key=True)

    def join(count: int) -> list[asyncio.Task[bool]]:
        return [asyncio.create_task(batcher.check("event", generate_id())) for _ in range(count)]

    reading = join(3)
    await started.wait()
    waiting = join(300)
    await asyncio.sleep(0)
    # The stream each batch was opened for leaves, and so does everyone in the full batch.
    for stream in (reading[0], *waiting[:256]):
        stream.cancel()
    await asyncio.sleep(0)
    late = join(1)
    release.set()
    answers = await asyncio.gather(*reading, *waiting, *late, return_exceptions=True)

    left = [isinstance(answer, asyncio.CancelledError) for answer in answers]
    assert left == [True, False, False, *[True] * 256, *[False] * 44, False]
    assert all(answer is True for answer in answers if not isinstance(answer, BaseException))
    assert reads == [3, 45]
