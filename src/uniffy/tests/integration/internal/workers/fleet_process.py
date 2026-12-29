"""An egress worker process on a queue of its own, for tests that send it real signals.

Runs the production runner with the production fleet settings. Only the jobs are replaced, and the
startup hook, because these jobs need no database, search or storage.
"""

import asyncio
import os
import signal
import sys
from dataclasses import replace
from typing import Any

from uniffy.core.jobs import QueueName
from uniffy.core.jobs.shutdown import worker_is_stopping
from uniffy.domains.agents.bridge.jobs.contracts import DELIVER_CHAT_TRIGGER
from uniffy.domains.agents.cron.jobs.contracts import EXECUTE_SINGLE_AGENT_CRON_TASK
from uniffy.domains.agents.runtime.jobs.contracts import RUN_AGENT_SESSION
from uniffy.vendor.arq import func
from uniffy.workers.fleets.egress import EgressWorkerSettings
from uniffy.workers.registry import EGRESS_JOBS
from uniffy.workers.runner import run_worker_with_restart

HELD_JOB = "held_job"
STOPPING_JOB = "stopping_job"
LISTENING_JOB = "listening_job"
# Production registrations, with a body that acts on nothing.
AGENT_RUNS = (
    RUN_AGENT_SESSION.name,
    EXECUTE_SINGLE_AGENT_CRON_TASK.name,
    DELIVER_CHAT_TRIGGER.name,
)


def log_key(queue: str) -> str:
    return f"{queue}:log"


def release_key(queue: str) -> str:
    return f"{queue}:release"


async def held_job(ctx: dict[str, Any], name: str) -> None:
    """Runs until the test releases it."""
    pool, queue = ctx["valkey"], ctx["job_queue"]
    await pool.rpush(log_key(queue), f"{name} started")
    try:
        while not await pool.exists(release_key(queue)):
            await asyncio.sleep(0.02)
    except asyncio.CancelledError:
        await pool.rpush(log_key(queue), f"{name} cancelled")
        raise
    await pool.rpush(log_key(queue), f"{name} finished")


async def stopping_job(ctx: dict[str, Any], name: str) -> None:
    """Asks its own worker to stop, as a deploy does while the worker reads a backlog."""
    await ctx["valkey"].rpush(log_key(ctx["job_queue"]), f"{name} started")
    os.kill(os.getpid(), signal.SIGTERM)


async def listening_job(ctx: dict[str, Any], name: str) -> None:
    """Runs until its worker is told to stop, as a job that works through a list does."""
    pool, queue = ctx["valkey"], ctx["job_queue"]
    await pool.rpush(log_key(queue), f"{name} started")
    while not worker_is_stopping(ctx):
        await asyncio.sleep(0.02)
    await pool.rpush(log_key(queue), f"{name} heard the stop")


async def on_startup(ctx: dict[str, Any]) -> None:
    ctx["queue"] = QueueName.EGRESS


if __name__ == "__main__":
    settings = type(
        "Settings",
        (),
        {
            **vars(EgressWorkerSettings),
            "queue_name": sys.argv[1],
            "functions": [
                *(replace(job, coroutine=held_job) for job in EGRESS_JOBS if job.name in AGENT_RUNS),
                func(held_job, name=HELD_JOB),
                func(stopping_job, name=STOPPING_JOB),
                func(listening_job, name=LISTENING_JOB),
            ],
            "cron_jobs": [],
            "on_startup": on_startup,
            "on_shutdown": None,
        },
    )
    run_worker_with_restart(settings, app_name="test-worker", metrics_port=0, queue=QueueName.EGRESS)
