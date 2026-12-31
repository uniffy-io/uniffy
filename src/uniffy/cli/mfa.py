import asyncio
import sys
from typing import Final

import click

from uniffy.core import env

ENV_GATE: Final = "UNIFFY_BREAK_GLASS_ENABLED"
OPERATOR_ENV: Final = "UNIFFY_BREAK_GLASS_OPERATOR"

_REFUSED: Final = 2
_UNKNOWN_USER: Final = 3


@click.group()
def mfa() -> None:
    """Two factor authentication."""


@mfa.command()
@click.option("--user-email", required=True, help="Email address of the account, exact match.")
@click.option("--reason", required=True, help="Justification for the audit log.")
@click.option(
    "--operator",
    help=f"Who runs this: an email, a user name or a ticket id. Defaults to ${OPERATOR_ENV}.",
)
@click.option("--yes", is_flag=True, help="Skip the question, for use without a terminal.")
def reset(user_email: str, reason: str, operator: str | None, yes: bool) -> None:
    """Turn off two factor authentication for one person.

    For self hosted deployments. It needs UNIFFY_BREAK_GLASS_ENABLED=1 and writes an audit entry
    that names the operator.
    """
    if env.text(ENV_GATE).strip() != "1":  # noqa: PLR2004 - environment value
        click.echo(f"break-glass disabled: set {ENV_GATE}=1 to enable this command", err=True)
        sys.exit(_REFUSED)

    operator = (env.text(OPERATOR_ENV) if operator is None else operator).strip()
    if not operator:
        click.echo(
            f"--operator is required (or set ${OPERATOR_ENV}); refusing to write "
            "an unattributed break-glass audit row.",
            err=True,
        )
        sys.exit(_REFUSED)

    if not yes:
        prompt = (
            f"About to disable MFA on {user_email!r} as operator "
            f"{operator!r}. Reason: {reason!r}. Continue? [y/N]: "
        )
        if input(prompt).strip().lower() not in {"y", "yes"}:
            click.echo("Aborted.")
            sys.exit(1)

    from uniffy.oneshot.mfa import UnknownUserError, reset_mfa

    try:
        asyncio.run(reset_mfa(user_email, reason, operator=operator))
    except UnknownUserError as exc:
        click.echo(exc, err=True)
        sys.exit(_UNKNOWN_USER)
    click.echo(f"MFA disabled on {user_email} by operator {operator}. Audit row written.")
