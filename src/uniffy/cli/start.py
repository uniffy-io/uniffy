import click

from uniffy.core import env
from uniffy.infrastructure.observability.bootstrap import bootstrap_multiproc_metrics


@click.group()
def start() -> None:
    """Run one process of the deployment."""


# Each command sets up the metrics directory before its imports, because prometheus_client looks
# for it once, when it is first imported.


@start.command()
def backend() -> None:
    """Serve the API and live connections."""
    bootstrap_multiproc_metrics("backend")

    from uniffy.transport.server import backend_server

    backend_server("uniffy.factory:create_app").serve()


@start.command()
def worker_core() -> None:
    """Run short jobs, deliveries and schedules."""
    bootstrap_multiproc_metrics("worker-core")

    from uniffy.workers.fleets import CoreWorkerSettings

    _run_worker(
        CoreWorkerSettings, "worker-core", env.integer("UNIFFY_WORKER_CORE_METRICS_PORT", 9091)
    )


@start.command()
def worker_egress() -> None:
    """Run agents and calls to outside services."""
    bootstrap_multiproc_metrics("worker-egress")

    from uniffy.workers.fleets import EgressWorkerSettings

    _run_worker(
        EgressWorkerSettings,
        "worker-egress",
        env.integer("UNIFFY_WORKER_EGRESS_METRICS_PORT", 9092),
    )


@start.command()
def worker_media() -> None:
    """Run video, thumbnail and document processing."""
    bootstrap_multiproc_metrics("worker-media")

    from uniffy.workers.fleets import MediaWorkerSettings

    _run_worker(
        MediaWorkerSettings, "worker-media", env.integer("UNIFFY_WORKER_MEDIA_METRICS_PORT", 9093)
    )


def _run_worker(settings: type, name: str, metrics_port: int) -> None:
    from uniffy.workers.runner import run_worker_with_restart

    run_worker_with_restart(
        settings,
        app_name=f"uniffy-{name}",
        metrics_port=metrics_port,
        queue=settings.resource_profile.queue,
    )
