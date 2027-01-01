"""Resolved SMTP configuration. One instance describes either the env default
or a per-org override.

Recognised ``mail.*`` keys (``from_address`` and ``smtp_host`` required, the rest optional):
``from_name``, ``reply_to``, ``smtp_port`` (587), ``smtp_username``, ``smtp_password``
(``is_secret=true``), ``smtp_use_tls`` (true), ``rate_limit_per_min`` (100).
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from enum import StrEnum
from typing import Any

from pydantic import BaseModel

from uniffy.core import env

MAIL_NAMESPACE = "mail"
MAIL_FROM_ADDRESS_KEY = "from_address"
MAIL_PASSWORD_KEY = "smtp_password"

SECRET_KEYS: frozenset[str] = frozenset({MAIL_PASSWORD_KEY})


class MailConfigSource(StrEnum):
    NONE = "none"
    ENV = "env"
    DEPLOYMENT = "deployment"
    ORGANIZATION = "org"


class MailConfig(BaseModel):
    """SMTP delivery configuration plus envelope metadata."""

    from_address: str
    from_name: str = "Uniffy"
    reply_to: str | None = None
    smtp_host: str
    smtp_port: int = 587
    smtp_username: str | None = None
    smtp_password: str | None = None
    smtp_use_tls: bool = True
    rate_limit_per_min: int = 100
    source: MailConfigSource = MailConfigSource.ENV

    @classmethod
    def from_env(cls) -> MailConfig | None:
        """System-default config from env. Returns ``None`` when
        ``UNIFFY_MAIL_FROM_ADDRESS``/``UNIFFY_SMTP_HOST`` are unset so dev boots without mail.
        """
        from_address = env.optional("UNIFFY_MAIL_FROM_ADDRESS")
        smtp_host = env.optional("UNIFFY_SMTP_HOST")
        if from_address is None or smtp_host is None:
            return None
        return cls(
            from_address=from_address,
            from_name=env.text("UNIFFY_MAIL_FROM_NAME", "Uniffy"),
            reply_to=env.optional("UNIFFY_MAIL_REPLY_TO"),
            smtp_host=smtp_host,
            smtp_port=env.integer("UNIFFY_SMTP_PORT", 587),
            smtp_username=env.optional("UNIFFY_SMTP_USERNAME"),
            smtp_password=env.text("UNIFFY_SMTP_PASSWORD") or None,
            smtp_use_tls=env.flag("UNIFFY_SMTP_USE_TLS", True),
            rate_limit_per_min=env.integer("UNIFFY_MAIL_RATE_LIMIT_PER_MIN", 100),
            source=MailConfigSource.ENV,
        )

    @classmethod
    async def from_deployment_settings(
        cls,
        settings: dict[str, OrgSettingRow],
        decryptor: Callable[[str], Awaitable[str]],
    ) -> MailConfig | None:
        """Deployment-scope config from ``deployment_settings`` rows;
        decryptor is :class:`DeploymentCipher`.
        """
        from_address = _plain(settings.get(MAIL_FROM_ADDRESS_KEY))
        smtp_host = _plain(settings.get("smtp_host"))
        if not from_address or not smtp_host:
            return None

        password: str | None = None
        password_row = settings.get(MAIL_PASSWORD_KEY)
        if password_row is not None and password_row.value_encrypted:
            password = await decryptor(password_row.value_encrypted)

        return cls(
            from_address=str(from_address),
            from_name=str(_plain(settings.get("from_name")) or "Uniffy"),
            reply_to=_str_or_none(_plain(settings.get("reply_to"))),
            smtp_host=str(smtp_host),
            smtp_port=int(_plain(settings.get("smtp_port")) or 587),
            smtp_username=_str_or_none(_plain(settings.get("smtp_username"))),
            smtp_password=password,
            smtp_use_tls=_bool(_plain(settings.get("smtp_use_tls")), default=True),
            rate_limit_per_min=int(_plain(settings.get("rate_limit_per_min")) or 100),
            source=MailConfigSource.DEPLOYMENT,
        )

    @classmethod
    async def from_org_settings(
        cls,
        settings: dict[str, OrgSettingRow],
        decryptor: Callable[[str], Awaitable[str]],
    ) -> MailConfig | None:
        """Per-org config from ``org_settings`` rows; ``decryptor`` is
        typically a closure over ``OrgCipher.decrypt``.
        """
        from_address = _plain(settings.get(MAIL_FROM_ADDRESS_KEY))
        smtp_host = _plain(settings.get("smtp_host"))
        if not from_address or not smtp_host:
            return None

        password: str | None = None
        password_row = settings.get(MAIL_PASSWORD_KEY)
        if password_row is not None and password_row.value_encrypted:
            password = await decryptor(password_row.value_encrypted)

        return cls(
            from_address=str(from_address),
            from_name=str(_plain(settings.get("from_name")) or "Uniffy"),
            reply_to=_str_or_none(_plain(settings.get("reply_to"))),
            smtp_host=str(smtp_host),
            smtp_port=int(_plain(settings.get("smtp_port")) or 587),
            smtp_username=_str_or_none(_plain(settings.get("smtp_username"))),
            smtp_password=password,
            smtp_use_tls=_bool(_plain(settings.get("smtp_use_tls")), default=True),
            rate_limit_per_min=int(_plain(settings.get("rate_limit_per_min")) or 100),
            source=MailConfigSource.ORGANIZATION,
        )


class OrgSettingRow:
    """Minimal protocol for ``OrgSetting`` rows fed into ``from_org_settings``."""

    value: Any
    value_encrypted: str | None
    is_secret: bool


def _plain(row: OrgSettingRow | None) -> Any:
    """Plain JSON value of a row, ``None`` if absent or secret."""
    if row is None or row.is_secret:
        return None
    return row.value


def _str_or_none(value: Any) -> str | None:
    if value is None:
        return None
    text = str(value)
    return text or None


def _bool(value: Any, *, default: bool) -> bool:
    if isinstance(value, bool):
        return value
    if value is None:
        return default
    if isinstance(value, str):
        return value.lower() in ("1", "true", "yes")
    return bool(value)
