import click

from uniffy.cli.mfa import mfa
from uniffy.cli.realtime import realtime
from uniffy.cli.schema import check_schema, migrate
from uniffy.cli.start import start


@click.group()
def root() -> None:
    """Uniffy processes and operator commands."""


root.add_command(start)
root.add_command(migrate)
root.add_command(check_schema)
root.add_command(realtime)
root.add_command(mfa)
