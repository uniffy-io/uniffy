import asyncio
import sys

import click


@click.group()
def realtime() -> None:
    """Live edits that are not in PostgreSQL yet."""


@realtime.command()
def checkpoint() -> None:
    """Save every buffered live edit to PostgreSQL, then exit.

    Run it before you wipe Valkey. The exit code is not 0 while Valkey still holds edits that could
    not be read, and the report lists them.
    """
    from loguru import logger

    from uniffy.oneshot.checkpoint import run_checkpoint

    # The report owns stdout. Without variable values in tracebacks, no connection URL is printed.
    logger.remove()
    logger.add(sys.stderr, level="WARNING", diagnose=False)
    sys.exit(asyncio.run(run_checkpoint()))
