from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest

from uniffy.core.jobs import QueueName
from uniffy.core.jobs.codec import deserialize_job_payload, serialize_job_payload
from uniffy.vendor.arq.jobs import serialize_job
from uniffy.vendor.arq.typing import JobRejectionReason
from uniffy.vendor.arq.utils import timestamp_ms
from uniffy.vendor.arq.worker import Worker, func
from uniffy.workers.reports import read_job_report


async def test_expired_job_reports_rejection_without_running_handler() -> None:
    handler_call = AsyncMock()

    async def handler(ctx) -> None:
        await handler_call(ctx)

    pipeline = MagicMock()
    pipeline.__aenter__ = AsyncMock(return_value=pipeline)
    pipeline.__aexit__ = AsyncMock(return_value=None)
    pipeline.execute = AsyncMock(return_value=(None, 1, None))
    pool = MagicMock()
    pool.pipeline.return_value = pipeline
    rejected = AsyncMock()
    worker = Worker(
        [func(handler, name="expired_job")],
        queue_name=QueueName.CORE.valkey_name,
        valkey_pool=pool,
        on_job_rejected=rejected,
        handle_signals=False,
    )
    worker.finish_failed_job = AsyncMock()

    await worker.run_job("expired-job-id", timestamp_ms())

    rejected.assert_awaited_once()
    assert rejected.await_args.kwargs["reason"] is JobRejectionReason.EXPIRED
    handler_call.assert_not_awaited()
    worker.finish_failed_job.assert_awaited_once()


@pytest.mark.parametrize(
    ("result", "job_status"),
    [
        ({"status": "error", "error": "provider rejected the key"}, "reported_failure"),
        ({"status": "failed"}, "reported_failure"),
        ({"status": "skipped", "reason": "lock_held"}, "success"),
        ({"status": "success"}, "success"),
        (None, "success"),
    ],
)
async def test_a_failure_the_handler_returns_is_not_counted_as_a_success(
    result: Any, job_status: str
) -> None:
    async def handler(ctx) -> Any:
        return result

    payload = serialize_job("report", (), {}, 1, timestamp_ms(), serializer=serialize_job_payload)
    pipeline = MagicMock()
    pipeline.__aenter__ = AsyncMock(return_value=pipeline)
    pipeline.__aexit__ = AsyncMock(return_value=None)
    pipeline.execute = AsyncMock(return_value=(payload, 1, None))
    pool = MagicMock()
    pool.pipeline.return_value = pipeline
    ended = AsyncMock()
    worker = Worker(
        [func(handler, name="report")],
        queue_name=QueueName.CORE.valkey_name,
        valkey_pool=pool,
        on_job_end=ended,
        read_job_report=read_job_report,
        handle_signals=False,
        job_serializer=serialize_job_payload,
        job_deserializer=deserialize_job_payload,
    )
    worker.finish_job = AsyncMock()

    await worker.run_job("report-job-id", timestamp_ms())

    ended.assert_awaited_once()
    assert ended.await_args.args[0]["job_status"] == job_status
    worker.finish_job.assert_awaited_once()
