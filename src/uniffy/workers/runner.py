"""ARQ worker runner that restarts with backoff after a lost connection or a schema not ready."""

import asyncio
import signal
import time
from typing import Any

from loguru import logger
from valkey.exceptions import ConnectionError as ValkeyConnectionError
from valkey.exceptions import TimeoutError as ValkeyTimeoutError
from valkey.exceptions import ValkeyError

from uniffy.core.jobs import QueueName
from uniffy.core.jobs.shutdown import WORKER_STOPPING_CTX_KEY
from uniffy.domains.billing.config import load_billing_config
from uniffy.infrastructure.database.schema import SchemaNotReadyError
from uniffy.infrastructure.observability.config import LoggingConfig
from uniffy.infrastructure.observability.logger import configure_logging
from uniffy.infrastructure.observability.prometheus import start_worker_metrics_server
from uniffy.vendor.arq import Worker
from uniffy.vendor.arq.worker import get_kwargs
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
    if isinstance(exc, SchemaNotReadyError):
        return WorkerRestartReason.SCHEMA_NOT_READY
    return WorkerRestartReason.RUNTIME_ERROR


class FleetWorker(Worker):
    """A worker that starts no job once it has been told to stop, and tells running jobs so."""

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self.ctx[WORKER_STOPPING_CTX_KEY] = lambda: not self.allow_pick_jobs

    async def start_jobs(self, job_ids: list[bytes]) -> None:
        # The signal can arrive between two jobs of a batch read before it. The rest of that batch
        # belongs to the next worker, which has the time to finish it.
        for job_id in job_ids:
            if not self.allow_pick_jobs or self.job_counter >= self.max_jobs:
                return
            await super().start_jobs([job_id])


def run_worker_with_restart(
    settings_cls: type,
    *,
    app_name: str,
    metrics_port: int,
    queue: QueueName,
) -> None:
    """Run an ARQ worker class with a connection-loss restart loop."""
    configure_logging(LoggingConfig.from_env(app_name))
    # Before the restart loop, which would retry a half-configured billing setup forever.
    load_billing_config()
    start_worker_metrics_server(metrics_port)
    WORKER_READY.labels(queue=queue).set(0)

    backoff = 1.0
    while True:
        started_at = time.monotonic()
        worker: Worker | None = None
        try:
            # The worker binds to the current loop. Closing it after each run cancels what the run
            # left behind, so a restart opens its clients on a fresh loop.
            with asyncio.Runner() as runner:
                runner.get_loop()
                worker = FleetWorker(**get_kwargs(settings_cls))
                # Only SIGTERM waits for running jobs. SIGINT comes from Ctrl+C and from the dev
                # reloader, which kills the process a few seconds later, so jobs are cancelled at
                # once and still get to clean up.
                worker.loop.add_signal_handler(signal.SIGINT, worker.handle_sig, signal.SIGINT)
                worker.run()
            break
        # A Valkey stall surfaces as a timeout, which is a ValkeyError but no ConnectionError.
        except (ValkeyError, ConnectionError, OSError, RuntimeError) as exc:
            uptime = time.monotonic() - started_at
            WORKER_READY.labels(queue=queue).set(0)
            if worker is not None and not worker.allow_pick_jobs:
                logger.opt(exception=True).warning(
                    "Worker lost a connection while it was stopping (app={app})", app=app_name
                )
                break
            reason = _restart_reason(exc)
            WORKER_RESTARTS_TOTAL.labels(queue=queue, reason=reason).inc()
            if isinstance(exc, SchemaNotReadyError):
                # The message says it all, and it repeats until someone runs `migrate`.
                logger.warning(
                    "Worker is not ready. {} Next check in {:.0f}s", exc, backoff, app=app_name
                )
            else:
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
