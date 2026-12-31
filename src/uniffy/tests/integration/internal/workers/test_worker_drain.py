"""A deploy lets the egress worker finish its jobs: real processes, real signals, real Valkey."""

import asyncio
import os
import signal
import sys
from collections.abc import AsyncGenerator, AsyncIterator
from contextlib import asynccontextmanager

import pytest

from uniffy.core.jobs.codec import deserialize_job_payload, serialize_job_payload
from uniffy.core.types import generate_id
from uniffy.infrastructure.valkey.config import ValkeyConfig
from uniffy.tests.integration.internal.workers.fleet_process import (
    AGENT_RUNS,
    HELD_JOB,
    LISTENING_JOB,
    STOPPING_JOB,
    log_key,
    release_key,
)
from uniffy.vendor.arq import ArqValkey, create_pool
from uniffy.vendor.arq.constants import (
    health_check_key_suffix,
    in_progress_key_prefix,
    job_key_prefix,
    retry_key_prefix,
)

_MODULE = "uniffy.tests.integration.internal.workers.fleet_process"
# Only stops a hung test.
HANG_SECONDS = 30
_DRAIN = "UNIFFY_WORKER_EGRESS_DRAIN_SECONDS"


class Deployment:
    """One queue, the jobs on it, and the worker process a test starts and signals."""

    def __init__(self, pool: ArqValkey, queue: str) -> None:
        self.pool = pool
        self.queue = queue
        self.job_ids: list[str] = []

    async def enqueue(self, function: str, name: str) -> None:
        job_id = str(generate_id())
        self.job_ids.append(job_id)
        await self.pool.enqueue_job(function, name, _job_id=job_id, _queue_name=self.queue)

    async def release(self) -> None:
        await self.pool.set(release_key(self.queue), "1")

    async def log(self) -> list[str]:
        return [entry.decode() for entry in await self.pool.lrange(log_key(self.queue), 0, -1)]

    async def logs(self, entry: str) -> None:
        async with asyncio.timeout(HANG_SECONDS):
            while entry not in await self.log():
                await asyncio.sleep(0.02)

    async def waiting(self) -> int:
        return await self.pool.zcard(self.queue)

    @asynccontextmanager
    async def worker(self, **environment: str) -> AsyncGenerator[asyncio.subprocess.Process]:
        inherited = {key: value for key, value in os.environ.items() if key != _DRAIN}
        process = await asyncio.create_subprocess_exec(
            sys.executable, "-m", _MODULE, self.queue, env={**inherited, **environment}
        )
        try:
            yield process
        finally:
            if process.returncode is None:
                process.kill()
                await process.wait()

    async def clean(self) -> None:
        prefixes = (job_key_prefix, retry_key_prefix, in_progress_key_prefix)
        await self.pool.delete(
            self.queue,
            log_key(self.queue),
            release_key(self.queue),
            self.queue + health_check_key_suffix,
            *(prefix + job_id for prefix in prefixes for job_id in self.job_ids),
        )


@pytest.fixture
async def deployment() -> AsyncIterator[Deployment]:
    pool = await create_pool(
        ValkeyConfig.from_env().to_arq_valkey_settings(),
        job_serializer=serialize_job_payload,
        job_deserializer=deserialize_job_payload,
    )
    deployed = Deployment(pool, f"test:worker-drain:{generate_id()}")
    try:
        yield deployed
    finally:
        await deployed.clean()
        await pool.aclose()


async def exit_code(process: asyncio.subprocess.Process) -> int:
    async with asyncio.timeout(HANG_SECONDS):
        return await process.wait()


async def test_a_running_job_finishes_after_sigterm_and_a_new_one_waits_for_the_next_worker(
    deployment,
):
    await deployment.enqueue(HELD_JOB, "running")
    async with deployment.worker() as process:
        await deployment.logs("running started")
        process.send_signal(signal.SIGTERM)
        await deployment.enqueue(HELD_JOB, "later")
        await deployment.release()
        assert await exit_code(process) == 0
    assert await deployment.log() == ["running started", "running finished"]
    assert await deployment.waiting() == 1

    async with deployment.worker():
        await deployment.logs("later finished")


async def test_a_backlog_already_read_from_the_queue_stays_for_the_next_worker(deployment):
    names = [f"job {number}" for number in range(40)]
    for name in names:
        await deployment.enqueue(STOPPING_JOB, name)
    async with deployment.worker() as process:
        assert await exit_code(process) == 0
    started = await deployment.log()
    assert 0 < len(started) < len(names)
    assert await deployment.waiting() == len(names) - len(started)


async def test_a_running_job_hears_that_its_worker_stops(deployment):
    await deployment.enqueue(LISTENING_JOB, "list")
    async with deployment.worker() as process:
        await deployment.logs("list started")
        process.send_signal(signal.SIGTERM)
        assert await exit_code(process) == 0
    assert await deployment.log() == ["list started", "list heard the stop"]


async def test_a_job_that_outlasts_the_wait_is_cancelled_and_cleans_up(deployment):
    await deployment.enqueue(HELD_JOB, "endless")
    async with deployment.worker(**{_DRAIN: "1"}) as process:
        await deployment.logs("endless started")
        process.send_signal(signal.SIGTERM)
        assert await exit_code(process) == 0
    assert await deployment.log() == ["endless started", "endless cancelled"]


@pytest.mark.parametrize("agent_run", AGENT_RUNS)
async def test_the_next_worker_does_not_start_a_cut_off_agent_run_again(deployment, agent_run):
    await deployment.enqueue(agent_run, "agent")
    async with deployment.worker(**{_DRAIN: "1"}) as process:
        await deployment.logs("agent started")
        process.send_signal(signal.SIGTERM)
        assert await exit_code(process) == 0

    await deployment.enqueue(HELD_JOB, "later")
    async with deployment.worker():
        await deployment.logs("later started")
        async with asyncio.timeout(HANG_SECONDS):
            while await deployment.waiting() > 1:
                await asyncio.sleep(0.02)
    assert await deployment.log() == ["agent started", "agent cancelled", "later started"]


async def test_the_dev_reloaders_interrupt_does_not_wait_for_running_jobs(deployment):
    await deployment.enqueue(HELD_JOB, "endless")
    async with deployment.worker(**{_DRAIN: "600"}) as process:
        await deployment.logs("endless started")
        process.send_signal(signal.SIGINT)
        assert await exit_code(process) == 0
    assert await deployment.log() == ["endless started", "endless cancelled"]


async def test_a_worker_that_loses_its_queue_while_stopping_does_not_start_over(deployment):
    await deployment.enqueue(HELD_JOB, "endless")
    async with deployment.worker(**{_DRAIN: "3", "UNIFFY_WORKER_HEALTH_CHECK_INTERVAL_SECONDS": "1"}) as process:
        await deployment.logs("endless started")
        process.send_signal(signal.SIGTERM)
        # Every read of the queue fails from here on, in this process and in a restarted worker.
        await deployment.pool.set(deployment.queue, "not a queue")
        assert await exit_code(process) == 0
    assert await deployment.log() == ["endless started", "endless cancelled"]
