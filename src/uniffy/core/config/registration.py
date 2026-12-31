"""Resolve deployment-wide public registration policy."""

from __future__ import annotations

from dataclasses import dataclass

from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core import env
from uniffy.core.config.settings import DeploymentSettingsOperations
from uniffy.core.config.source import SettingSource

PUBLIC_REGISTRATION_NAMESPACE = "system"
PUBLIC_REGISTRATION_KEY = "public_registration"
_PUBLIC_REGISTRATION_ENV = "UNIFFY_ALLOW_PUBLIC_REGISTRATION"


@dataclass(frozen=True, slots=True)
class PublicRegistrationState:
    enabled: bool
    source: SettingSource


def _parse_bool(value: object, *, default: bool) -> bool:
    if isinstance(value, bool):
        return value
    if value is None:
        return default
    if isinstance(value, str):
        return value.strip().lower() in ("1", "true", "yes")
    return bool(value)


def _env_public_registration() -> bool | None:
    raw = env.optional(_PUBLIC_REGISTRATION_ENV)
    return None if raw is None else _parse_bool(raw, default=False)


async def resolve_public_registration(session: AsyncSession) -> PublicRegistrationState:
    settings = DeploymentSettingsOperations(session)
    rows = await settings.get_namespace(PUBLIC_REGISTRATION_NAMESPACE)
    row = rows.get(PUBLIC_REGISTRATION_KEY)
    if row is not None and not row.is_secret:
        return PublicRegistrationState(
            enabled=_parse_bool(row.value, default=False),
            source=SettingSource.DEPLOYMENT,
        )

    env_value = _env_public_registration()
    if env_value is not None:
        return PublicRegistrationState(enabled=env_value, source=SettingSource.ENV)
    return PublicRegistrationState(enabled=False, source=SettingSource.DEFAULT)


async def public_registration_enabled(session: AsyncSession) -> bool:
    return (await resolve_public_registration(session)).enabled
