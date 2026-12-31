"""ARQ configuration for media processing."""

from datetime import UTC

from uniffy.core import env
from uniffy.core.jobs import QueueName
from uniffy.core.jobs.codec import deserialize_job_payload, serialize_job_payload
from uniffy.infrastructure.valkey.config import ValkeyConfig
from uniffy.workers.lifecycle import (
    MEDIA_RESOURCE_PROFILE,
    media_on_shutdown,
    media_on_startup,
    on_health_check,
    on_job_end,
    on_job_rejected,
    on_job_start,
)
from uniffy.workers.registry import MEDIA_JOBS
from uniffy.workers.reports import read_job_report


class MediaWorkerSettings:
    timezone = UTC
    queue_name = QueueName.MEDIA.valkey_name
    resource_profile = MEDIA_RESOURCE_PROFILE
    functions = list(MEDIA_JOBS)
    on_startup = media_on_startup
    on_shutdown = media_on_shutdown
    on_job_start = on_job_start
    on_job_end = on_job_end
    on_job_rejected = on_job_rejected
    on_health_check = on_health_check
    read_job_report = read_job_report
    valkey_settings = ValkeyConfig.from_env().to_arq_valkey_settings()
    job_serializer = serialize_job_payload
    job_deserializer = deserialize_job_payload
    max_jobs = max(1, env.integer("UNIFFY_WORKER_MEDIA_MAX_JOBS", 2))
    job_timeout = env.integer("UNIFFY_WORKER_MEDIA_JOB_TIMEOUT_SECONDS", 300)
    keep_result = 0
    poll_delay = env.number("UNIFFY_WORKER_MEDIA_POLL_DELAY_SECONDS", 0.5)
    max_tries = env.integer("UNIFFY_WORKER_MAX_TRIES", 3)
    health_check_interval = env.integer("UNIFFY_WORKER_HEALTH_CHECK_INTERVAL_SECONDS", 30)
