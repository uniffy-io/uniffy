"""ARQ configuration for the core worker fleet."""

from datetime import UTC

from uniffy.core import env
from uniffy.core.jobs import QueueName
from uniffy.core.jobs.codec import deserialize_job_payload, serialize_job_payload
from uniffy.infrastructure.valkey.config import ValkeyConfig
from uniffy.workers.lifecycle import (
    CORE_RESOURCE_PROFILE,
    core_on_shutdown,
    core_on_startup,
    on_health_check,
    on_job_end,
    on_job_rejected,
    on_job_start,
)
from uniffy.workers.registry import CORE_CRON_JOBS, CORE_JOBS
from uniffy.workers.reports import read_job_report

_valkey_settings = ValkeyConfig.from_env().to_arq_valkey_settings()
_job_timeout = env.integer("UNIFFY_WORKER_CORE_JOB_TIMEOUT_SECONDS", 300)
_keep_result = env.integer("UNIFFY_WORKER_KEEP_RESULT_SECONDS", 3600)
_max_tries = env.integer("UNIFFY_WORKER_MAX_TRIES", 3)
_health_check_interval = env.integer("UNIFFY_WORKER_HEALTH_CHECK_INTERVAL_SECONDS", 30)


class CoreWorkerSettings:
    """Core worker fleet: short jobs and cron schedules."""

    # Hour-pinned crons must not follow the host zone (DST double-fire/skip).
    timezone = UTC
    queue_name = QueueName.CORE.valkey_name
    resource_profile = CORE_RESOURCE_PROFILE
    functions = list(CORE_JOBS)
    cron_jobs = list(CORE_CRON_JOBS)
    on_startup = core_on_startup
    on_shutdown = core_on_shutdown
    on_job_start = on_job_start
    on_job_end = on_job_end
    on_job_rejected = on_job_rejected
    on_health_check = on_health_check
    read_job_report = read_job_report
    valkey_settings = _valkey_settings
    job_serializer = serialize_job_payload
    job_deserializer = deserialize_job_payload
    max_jobs = env.integer("UNIFFY_WORKER_CORE_MAX_JOBS", 10)
    job_timeout = _job_timeout
    keep_result = _keep_result
    poll_delay = env.number("UNIFFY_WORKER_CORE_POLL_DELAY_SECONDS", 0.5)
    max_tries = _max_tries
    health_check_interval = _health_check_interval
