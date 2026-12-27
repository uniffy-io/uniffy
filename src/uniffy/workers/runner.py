"""ARQ worker runner with exponential-backoff restart on Valkey connection loss."""

import asyncio
import os
import time

from loguru import logger
from valkey.exceptions import ConnectionError as ValkeyConnectionError
from valkey.exceptions import TimeoutError as ValkeyTimeoutError
from valkey.exceptions import ValkeyError

from uniffy.core.jobs import QueueName
from uniffy.domains.billing.config import load_billing_config
from uniffy.infrastructure.observability.config import LoggingConfig
from uniffy.infrastructure.observability.logger import configure_logging
from uniffy.infrastructure.observability.prometheus import start_worker_metrics_server
from uniffy.vendor.arq import run_worker
from uniffy.workers.metrics import (
    WORKER_READY,
    WORKER_RESTARTS_TOTAL,
    WorkerRestartReason,
)

logger = logger.bind(component="runner")

_MAX_BACKOFF = 30.0
_STABLE_THRESHOLD = 60.0


def _restart_reason(exc: BaseException) -> WorkerRestartReason:
    if isinstance(exc, (ValkeyConnectionError, ValkeyTimeoutError)):
        return WorkerRestartReason.VALKEY_CONNECTION
    if isinstance(exc, ConnectionError):
        return WorkerRestartReason.CONNECTION
    if isinstance(exc, OSError):
        return WorkerRestartReason.OS_ERROR
    return WorkerRestartReason.RUNTIME_ERROR


def run_worker_with_restart(
    settings_cls: type,
    *,
    app_name: str,
    metrics_port: int,
    queue: QueueName,
) -> None:
    """Run an ARQ worker class with a connection-loss restart loop."""
    configure_logging(
        config=LoggingConfig(
            app_name=app_name,
            app_version="0.1.0",
            console_log_level=os.getenv("LOG_LEVEL", "info").upper(),
            console_log_type=os.getenv("LOG_FORMAT", "console").lower(),
        )
    )
    # Before the restart loop, which would retry a half-configured billing setup forever.
    load_billing_config()
    start_worker_metrics_server(metrics_port)
    WORKER_READY.labels(queue=queue).set(0)

    backoff = 1.0
    while True:
        started_at = time.monotonic()
        try:
            # The worker binds to the current loop. Closing it after each run cancels what the run
            # left behind, so a restart opens its clients on a fresh loop.
            with asyncio.Runner() as runner:
                runner.get_loop()
                run_worker(settings_cls)
            break
        # A Valkey stall surfaces as a timeout, which is a ValkeyError but no ConnectionError.
        except (ValkeyError, ConnectionError, OSError, RuntimeError) as exc:
            uptime = time.monotonic() - started_at
            WORKER_READY.labels(queue=queue).set(0)
            reason = _restart_reason(exc)
            WORKER_RESTARTS_TOTAL.labels(queue=queue, reason=reason).inc()
            logger.opt(exception=True).warning(
                "Worker stopped ({reason}), restarting in "
                "{delay:.1f}s (uptime was {uptime:.0f}s, app={app})",
                reason=reason.value,
                delay=backoff,
                uptime=uptime,
                app=app_name,
            )
            if uptime >= _STABLE_THRESHOLD:
                backoff = 1.0
            time.sleep(backoff)
            backoff = min(backoff * 2, _MAX_BACKOFF)
        except KeyboardInterrupt:
            break
