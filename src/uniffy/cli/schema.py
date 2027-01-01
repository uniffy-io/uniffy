import asyncio
import sys

import click


@click.command()
def migrate() -> None:
    """Prepare the database, the search index and the bucket.

    Every other process needs this to have finished once for its version. It is safe to run again
    at any time.
    """
    from uniffy.infrastructure.observability.config import LoggingConfig
    from uniffy.infrastructure.observability.logger import configure_logging
    from uniffy.oneshot.deployment import prepare_deployment

    configure_logging(LoggingConfig.from_env("uniffy-migrate"))
    asyncio.run(prepare_deployment())


@click.command()
@click.option(
    "--wait",
    type=click.IntRange(min=0),
    default=0,
    metavar="SECONDS",
    help="Repeat the check for up to this long, also while PostgreSQL is unreachable.",
)
def check_schema(wait: int) -> None:
    """Exit 0 when the database is ready for this version, else 1."""
    from uniffy.infrastructure.database.schema import SchemaNotReadyError, wait_for_schema
    from uniffy.infrastructure.observability.config import LoggingConfig
    from uniffy.infrastructure.observability.logger import configure_logging

    configure_logging(LoggingConfig.from_env("uniffy-check-schema"))
    try:
        asyncio.run(wait_for_schema(wait))
    except SchemaNotReadyError as exc:
        click.echo(exc, err=True)
        sys.exit(1)
    click.echo("The database is ready.")
