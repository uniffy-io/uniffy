"""Dispatch typed job references without importing worker handlers."""

import asyncio
from collections.abc import Generator
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any

from loguru import logger

from uniffy.core.errors import UnavailableError
from uniffy.core.jobs.metrics import WORKER_JOB_ENQUEUE_TOTAL
from uniffy.infrastructure.valkey.queue import get_queue, get_queue_safe
from uniffy.vendor.arq.jobs import Job

from .types import JobEnqueueOutcome, JobRef

logger = logger.bind(component="core.jobs.dispatch")

_RESULT_POLL_SECONDS = 0.25


@dataclass(frozen=True, slots=True)
class JobEnqueueResult:
    job: Job | None
    outcome: JobEnqueueOutcome


async def enqueue_job(ref: JobRef, *args: Any, **kwargs: Any) -> Job | None:
    try:
        queue = get_queue(ref.queue)
    except RuntimeError as exc:
        _record_failure(ref, JobEnqueueOutcome.UNAVAILABLE, exc)
        raise

    with _failures_recorded(ref):
        job = await queue.enqueue_job(ref.name, *args, **kwargs)

    outcome = JobEnqueueOutcome.DEDUPLICATED if job is None else JobEnqueueOutcome.ENQUEUED
    _record_outcome(ref, outcome)
    return job


async def enqueue_job_reconnecting(
    ref: JobRef,
    *args: Any,
    **kwargs: Any,
) -> JobEnqueueResult:
    with _failures_recorded(ref):
        queue = await get_queue_safe(ref.queue)
    if queue is None:
        outcome = JobEnqueueOutcome.UNAVAILABLE
        _record_failure(ref, outcome, "the queue pool could not be opened")
        return JobEnqueueResult(job=None, outcome=outcome)

    with _failures_recorded(ref):
        job = await queue.enqueue_job(ref.name, *args, **kwargs)

    outcome = JobEnqueueOutcome.DEDUPLICATED if job is None else JobEnqueueOutcome.ENQUEUED
    _record_outcome(ref, outcome)
    return JobEnqueueResult(job=job, outcome=outcome)


async def run_job_and_wait(ref: JobRef, *args: Any, timeout: float, **kwargs: Any) -> Any:
    """Enqueue and wait for the handler's return value, for a caller whose answer depends on it.

    Raises ``UnavailableError`` when the queue is down or refuses the job, and
    ``TimeoutError`` when the worker does not answer in time.
    """
    result = await enqueue_job_reconnecting(ref, *args, **kwargs)
    if result.job is None:
        raise UnavailableError(f"{ref.name} could not be queued")
    return await result.job.result(timeout=timeout, poll_delay=_RESULT_POLL_SECONDS)


def _record_outcome(ref: JobRef, outcome: JobEnqueueOutcome) -> None:
    WORKER_JOB_ENQUEUE_TOTAL.labels(
        queue=ref.queue,
        job_name=ref.name,
        outcome=outcome,
    ).inc()


def _record_failure(ref: JobRef, outcome: JobEnqueueOutcome, cause: BaseException | str) -> None:
    """Log the cause here, because most callers treat a lost wakeup as recoverable and drop it."""
    _record_outcome(ref, outcome)
    # No traceback: the arguments on the stack can be a token or an address.
    detail = f"{type(cause).__name__}: {cause}" if isinstance(cause, BaseException) else cause
    logger.warning(
        "Job {} was not enqueued: {}", ref.name, detail, queue=ref.queue, outcome=outcome.value
    )


@contextmanager
def _failures_recorded(ref: JobRef) -> Generator[None]:
    try:
        yield
    except asyncio.CancelledError:
        _record_failure(ref, JobEnqueueOutcome.CANCELLED, "cancelled before the queue answered")
        raise
    except Exception as exc:
        _record_failure(ref, JobEnqueueOutcome.ERROR, exc)
        raise
