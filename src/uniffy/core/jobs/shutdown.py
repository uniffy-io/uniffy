"""Lets a job that works through a list learn that its worker is about to stop."""

from typing import Any

WORKER_STOPPING_CTX_KEY = "worker_stopping"


def worker_is_stopping(ctx: dict[str, Any]) -> bool:
    """Whether to start nothing new, because the wait for running jobs is short."""
    stopping = ctx.get(WORKER_STOPPING_CTX_KEY)
    return stopping is not None and stopping()
