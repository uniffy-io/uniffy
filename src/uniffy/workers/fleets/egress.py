"""ARQ configuration for the egress worker fleet."""

from datetime import UTC

from uniffy.core import env
from uniffy.core.jobs import QueueName
from uniffy.core.jobs.codec import deserialize_job_payload, serialize_job_payload
from uniffy.infrastructure.valkey.config import ValkeyConfig
from uniffy.workers.lifecycle import (
    EGRESS_RESOURCE_PROFILE,
    egress_on_shutdown,
    egress_on_startup,
    on_health_check,
    on_job_end,
    on_job_rejected,
    on_job_start,
)
from uniffy.workers.registry import EGRESS_CRON_JOBS, EGRESS_JOBS
from uniffy.workers.reports import read_job_report

_valkey_settings = ValkeyConfig.from_env().to_arq_valkey_settings()
_job_timeout = env.integer("UNIFFY_WORKER_EGRESS_JOB_TIMEOUT_SECONDS", 900)
_keep_result = env.integer("UNIFFY_WORKER_KEEP_RESULT_SECONDS", 3600)
_max_tries = env.integer("UNIFFY_WORKER_MAX_TRIES", 3)
_health_check_interval = env.integer("UNIFFY_WORKER_HEALTH_CHECK_INTERVAL_SECONDS", 30)


class EgressWorkerSettings:
    """Egress worker fleet: outbound LLM and slow I/O jobs."""

    timezone = UTC
    queue_name = QueueName.EGRESS.valkey_name
    resource_profile = EGRESS_RESOURCE_PROFILE
    functions = list(EGRESS_JOBS)
    cron_jobs = list(EGRESS_CRON_JOBS)
    on_startup = egress_on_startup
    on_shutdown = egress_on_shutdown
    on_job_start = on_job_start
    on_job_end = on_job_end
    on_job_rejected = on_job_rejected
    on_health_check = on_health_check
    read_job_report = read_job_report
    valkey_settings = _valkey_settings
    job_serializer = serialize_job_payload
    job_deserializer = deserialize_job_payload
    max_jobs = env.integer("UNIFFY_WORKER_EGRESS_MAX_JOBS", 50)
    job_timeout = _job_timeout
    # Must end well before the platform kills the process, or no job gets to clean up. The default
    # leaves ten of the thirty seconds Kubernetes grants a pod.
    job_completion_wait = env.integer("UNIFFY_WORKER_EGRESS_DRAIN_SECONDS", 20)
    keep_result = _keep_result
    poll_delay = env.number("UNIFFY_WORKER_EGRESS_POLL_DELAY_SECONDS", 0.05)
    max_tries = _max_tries
    health_check_interval = _health_check_interval
