"""Resolve how long a deleted account stays restorable before it is erased."""

from __future__ import annotations

from dataclasses import dataclass

from loguru import logger
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core import env
from uniffy.core.config.settings import DeploymentSettingsOperations
from uniffy.core.config.source import SettingSource

logger = logger.bind(component="core.config.account_deletion")

ACCOUNT_DELETION_NAMESPACE = "system"
ACCOUNT_DELETION_GRACE_KEY = "account_deletion_grace_days"
_ACCOUNT_DELETION_GRACE_ENV = "UNIFFY_ACCOUNT_DELETION_GRACE_DAYS"

DEFAULT_ACCOUNT_DELETION_GRACE_DAYS = 14
# The erasure run and backup turnover still have to fit inside one month of the request.
MAX_ACCOUNT_DELETION_GRACE_DAYS = 30

_warned_values: set[tuple[SettingSource, str]] = set()


@dataclass(frozen=True, slots=True)
class AccountDeletionGrace:
    days: int
    source: SettingSource


def parse_grace_days(raw: object, *, source: SettingSource) -> int | None:
    """An out-of-range or malformed value counts as unset and falls through to the next tier."""
    days: int | None = None
    if isinstance(raw, bool):
        days = None
    elif isinstance(raw, int):
        days = raw
    elif isinstance(raw, str) and raw.strip().lstrip("+").isdigit():
        days = int(raw.strip())
    if days is not None and 0 <= days <= MAX_ACCOUNT_DELETION_GRACE_DAYS:
        return days
    seen = (source, repr(raw))
    if seen not in _warned_values:
        _warned_values.add(seen)
        logger.warning(
            "Ignoring an invalid account deletion grace period",
            value=repr(raw),
            source=source.value,
        )
    return None


async def resolve_account_deletion_grace(session: AsyncSession) -> AccountDeletionGrace:
    rows = await DeploymentSettingsOperations(session).get_namespace(ACCOUNT_DELETION_NAMESPACE)
    row = rows.get(ACCOUNT_DELETION_GRACE_KEY)
    if row is not None and not row.is_secret:
        days = parse_grace_days(row.value, source=SettingSource.DEPLOYMENT)
        if days is not None:
            return AccountDeletionGrace(days=days, source=SettingSource.DEPLOYMENT)

    return server_default_account_deletion_grace()


def server_default_account_deletion_grace() -> AccountDeletionGrace:
    """What applies without an operator's value: the environment, then the built-in default."""
    raw = env.optional(_ACCOUNT_DELETION_GRACE_ENV)
    if raw is not None:
        days = parse_grace_days(raw, source=SettingSource.ENV)
        if days is not None:
            return AccountDeletionGrace(days=days, source=SettingSource.ENV)

    return AccountDeletionGrace(
        days=DEFAULT_ACCOUNT_DELETION_GRACE_DAYS, source=SettingSource.DEFAULT
    )
