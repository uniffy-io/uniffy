"""Mails that accompany an account deletion; every state they report is also shown in the app."""

from datetime import datetime
from typing import Any
from uuid import UUID

from loguru import logger

from uniffy.core.jobs import enqueue_job
from uniffy.core.json_codec import dumps_str
from uniffy.domains.mail.jobs.contracts import SEND_EMAIL

logger = logger.bind(component="users.deletion.mail")

SCHEDULED_TEMPLATE = "auth/account_deletion_scheduled"
REMINDER_TEMPLATE = "auth/account_deletion_reminder"
CANCELLED_TEMPLATE = "auth/account_deletion_cancelled"
DELETED_TEMPLATE = "auth/account_deleted"
_MAIL_DATE_FORMAT = "%B %d, %Y at %H:%M UTC"


def format_mail_date(moment: datetime) -> str:
    return moment.strftime(_MAIL_DATE_FORMAT)


async def enqueue_account_mail(
    *,
    email: str,
    template: str,
    context: dict[str, Any],
    deletion_id: UUID,
    user_id: UUID,
) -> bool:
    """False when the queue refused the mail; the request it reports is already committed.

    Each request sends a template once, so a caller that lost the answer may ask again.
    """
    message_id = f"{template}/{deletion_id}"
    try:
        await enqueue_job(
            SEND_EMAIL,
            email,
            template,
            dumps_str(context),
            organization_id=None,
            idempotency_key=message_id,
            user_id=str(user_id),
            _job_id=message_id,
        )
    except Exception as exc:
        # Neither the address nor an error that may quote it belongs in a log.
        logger.warning(
            "account deletion mail was not queued",
            template=template,
            user_id=str(user_id),
            error_type=type(exc).__name__,
        )
        return False
    return True
