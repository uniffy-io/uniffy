"""Public entry point for every outbound mail caller (ARQ task, admin RPCs)."""

from __future__ import annotations

import re
import time
from collections.abc import Callable, Sequence
from contextlib import AbstractAsyncContextManager
from email.message import EmailMessage
from typing import Any
from uuid import UUID

from loguru import logger

from uniffy.core.audit import write_audit_event
from uniffy.core.audit.actions import Action
from uniffy.core.mail.backends import build_backend
from uniffy.core.mail.backends.base import MailResult
from uniffy.core.mail.config import MailConfig
from uniffy.core.mail.errors import (
    MailProviderError,
    MailSuppressedError,
)
from uniffy.core.mail.metrics import (
    MAIL_RATE_LIMITED_TOTAL,
    MAIL_SEND_DURATION_SECONDS,
    MAIL_SENT_TOTAL,
    MAIL_SUPPRESSED_TOTAL,
)
from uniffy.core.mail.parts import ICALENDAR_SUBTYPE, CalendarPart, MailAttachment
from uniffy.core.mail.rate_limit import check_send_rate_limit
from uniffy.core.mail.rendering import render_template
from uniffy.core.mail.resolver import MailConfigResolver
from uniffy.core.mail.suppression import SuppressionRepository, _normalize
from uniffy.core.mail.templates import get_template
from uniffy.core.models.audit.event import AuditResourceType
from uniffy.core.users.deletion import account_erasure_started
from uniffy.infrastructure.database.session import open_session

logger = logger.bind(component="mail")

_ADDRESS = re.compile(r"[^\s<>()\[\]\"',;:@]+@[^\s<>()\[\]\"',;:@]+")
_REDACTED_ADDRESS = "[address]"

SessionFactory = Callable[[], AbstractAsyncContextManager[Any]]


class MailSender:
    """Dispatch pipeline: resolve config, check suppression, rate limit, render, send, audit."""

    def __init__(self, session_factory: SessionFactory | None = None) -> None:
        self._session_factory: SessionFactory = session_factory or open_session

    async def send(
        self,
        *,
        recipient_email: str,
        template_name: str,
        context: dict[str, Any],
        organization_id: UUID | None = None,
        idempotency_key: str | None = None,
        user_id: UUID | None = None,
        attachments: Sequence[MailAttachment] = (),
        calendar_part: CalendarPart | None = None,
    ) -> MailResult:
        """Render ``template_name`` and dispatch through the resolved backend.

        Audit rows are the only forensics source - ``mail.sent`` on success,
        ``mail.send_failed`` on backend rejection, ``mail.suppressed`` when the
        recipient is suppressed. Audit writes use a fresh session because the
        SMTP submission has already happened; failures are logged and swallowed.

        ``organization_id=None`` forces the system env config (pre-org password
        resets, platform announcements).
        """
        recipient = _normalize(recipient_email)
        get_template(template_name)

        started = time.perf_counter()
        config: MailConfig
        async with self._session_factory() as session:
            config = await MailConfigResolver(session).resolve(organization_id)

            suppression = SuppressionRepository(session)
            if await suppression.is_suppressed(recipient):
                MAIL_SUPPRESSED_TOTAL.labels(template=template_name).inc()
                await self._audit(
                    session=session,
                    action=Action.MAIL_SUPPRESSED,
                    organization_id=organization_id,
                    user_id=user_id,
                    template=template_name,
                    recipient=recipient,
                    config_source=config.source,
                    error="recipient on suppression list",
                )
                await session.commit()
                raise MailSuppressedError(
                    "The recipient is on the global suppression list",
                    details={"template": template_name},
                )

        scope = str(organization_id) if organization_id is not None else "system"
        scope_kind = "org" if organization_id is not None else "system"
        try:
            await check_send_rate_limit(scope, config.rate_limit_per_min)
        except Exception:
            MAIL_RATE_LIMITED_TOTAL.labels(scope_kind=scope_kind).inc()
            raise

        rendered = await render_template(template_name, context)
        message = _compose(
            config=config,
            recipient=recipient,
            subject=rendered.subject,
            html=rendered.html,
            text=rendered.text,
            attachments=attachments,
            calendar_part=calendar_part,
        )

        backend = build_backend(config)
        result = await backend.send(message, idempotency_key=idempotency_key)

        elapsed = time.perf_counter() - started
        MAIL_SEND_DURATION_SECONDS.labels(
            template=template_name,
            config_source=config.source,
        ).observe(elapsed)

        if result.success:
            MAIL_SENT_TOTAL.labels(
                template=template_name,
                status="sent",
                config_source=config.source,
            ).inc()
            logger.info(
                "mail sent",
                component="mail",
                template=template_name,
                config_source=config.source,
                provider_message_id=result.provider_message_id,
                user_id=str(user_id) if user_id else None,
            )
            await self._record_audit(
                action=Action.MAIL_SENT,
                organization_id=organization_id,
                user_id=user_id,
                template=template_name,
                recipient=recipient,
                config_source=config.source,
                provider_message_id=result.provider_message_id,
            )
            return result

        MAIL_SENT_TOTAL.labels(
            template=template_name,
            status="failed",
            config_source=config.source,
        ).inc()
        error = _without_addresses(result.error, sender=config.from_address)
        logger.warning(
            "mail send failed",
            component="mail",
            template=template_name,
            config_source=config.source,
            user_id=str(user_id) if user_id else None,
            error=error,
        )
        await self._record_audit(
            action=Action.MAIL_SEND_FAILED,
            organization_id=organization_id,
            user_id=user_id,
            template=template_name,
            recipient=recipient,
            config_source=config.source,
            error=error,
        )
        raise MailProviderError(
            error or "SMTP send failed without an error message",
            details={"template": template_name, "config_source": config.source},
        )

    @staticmethod
    async def _audit(
        *,
        session,
        action: str,
        organization_id: UUID | None,
        user_id: UUID | None,
        template: str,
        recipient: str,
        config_source: str,
        provider_message_id: str | None = None,
        error: str | None = None,
    ) -> None:
        """Add one ``audit_events`` row to the caller's session; caller commits."""
        details: dict[str, Any] = {
            "template": template,
            "recipient": recipient,
            "config_source": config_source,
        }
        if provider_message_id is not None:
            details["provider_message_id"] = provider_message_id
        if error is not None:
            details["error"] = error
        if user_id is not None and await account_erasure_started(session, user_id):
            # The last mails to an erased account go out to an address the log no longer keeps, and
            # what a mail server answers about it is not worth the risk of keeping either.
            del details["recipient"]
            details.pop("error", None)
        await write_audit_event(
            session,
            organization_id=organization_id,
            actor_user_id=user_id,
            action=action,
            resource_type=AuditResourceType.EMAIL,
            details=details,
        )

    async def _record_audit(
        self,
        *,
        action: str,
        organization_id: UUID | None,
        user_id: UUID | None,
        template: str,
        recipient: str,
        config_source: str,
        provider_message_id: str | None = None,
        error: str | None = None,
    ) -> None:
        """Persist one audit row for the send in a fresh session; failures are swallowed."""
        try:
            async with self._session_factory() as session:
                await self._audit(
                    session=session,
                    action=action,
                    organization_id=organization_id,
                    user_id=user_id,
                    template=template,
                    recipient=recipient,
                    config_source=config_source,
                    provider_message_id=provider_message_id,
                    error=error,
                )
                await session.commit()
        except Exception as exc:  # noqa: BLE001
            # The failed row quotes the recipient, so only the kind of error is logged.
            logger.error(
                "audit write failed for mail send",
                component="mail",
                action=action,
                template=template,
                user_id=str(user_id) if user_id else None,
                error_type=type(exc).__name__,
            )


def _without_addresses(error: str | None, *, sender: str) -> str | None:
    """Mail servers quote the recipient back, or the mailbox it forwards to, and this text reaches
    logs, job results and other errors. Our own sender address stays: it explains a refusal.
    """
    if error is None:
        return None
    return _ADDRESS.sub(
        lambda found: (
            found.group()
            if found.group().rstrip(".").lower() == sender.lower()
            else _REDACTED_ADDRESS
        ),
        error,
    )


def _compose(
    *,
    config: MailConfig,
    recipient: str,
    subject: str,
    html: str,
    text: str,
    attachments: Sequence[MailAttachment] = (),
    calendar_part: CalendarPart | None = None,
) -> EmailMessage:
    """Multi-part ``EmailMessage`` from rendered template and config envelope metadata."""
    message = EmailMessage()
    message["Subject"] = subject
    message["To"] = recipient
    if config.from_name:
        message["From"] = f"{config.from_name} <{config.from_address}>"
    else:
        message["From"] = config.from_address
    if config.reply_to:
        message["Reply-To"] = config.reply_to

    message.set_content(text)
    message.add_alternative(html, subtype="html")

    if calendar_part is not None:
        # Ordering is load-bearing: a client picks the LAST alternative it
        # understands, so the calendar body has to follow the HTML one.
        message.add_alternative(
            calendar_part.document.decode("utf-8"),
            subtype=ICALENDAR_SUBTYPE,
            params={"method": calendar_part.method.value},
        )

    for attachment in attachments:
        message.add_attachment(
            attachment.content,
            maintype=attachment.maintype,
            subtype=attachment.subtype,
            filename=attachment.filename,
        )
    return message


__all__ = ["MailSender"]
