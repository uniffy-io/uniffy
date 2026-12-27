"""Producer-facing notification background-job contracts."""

from collections.abc import Iterable
from uuid import UUID

from loguru import logger

from uniffy.core.jobs import (
    JobRecovery,
    JobRef,
    JobReliability,
    JobWorkload,
    QueueName,
    enqueue_job_reconnecting,
)

logger = logger.bind(component="notifications.jobs.contracts")

DELIVER_PUSH_NOTIFICATION = JobRef(
    name="deliver_push_notification",
    queue=QueueName.CORE,
    workload=JobWorkload.DELIVERY,
    reliability=JobReliability.BEST_EFFORT,
)
SEND_NOTIFICATION_EMAIL = JobRef(
    name="send_notification_email",
    queue=QueueName.CORE,
    workload=JobWorkload.DELIVERY,
    reliability=JobReliability.DURABLE,
    recovery=JobRecovery(
        fact="pending notification_email_deliveries row",
        trigger="10-second email dispatcher schedule",
    ),
)
SEND_NOTIFICATION_DIGEST = JobRef(
    name="send_notification_digest",
    queue=QueueName.CORE,
    workload=JobWorkload.DELIVERY,
    reliability=JobReliability.DURABLE,
    recovery=JobRecovery(
        fact="due notification_email_deliveries rows",
        trigger="10-second email dispatcher schedule",
    ),
)
DISPATCH_NOTIFICATION_EMAILS = JobRef(
    name="dispatch_notification_emails",
    queue=QueueName.CORE,
    workload=JobWorkload.DELIVERY,
    reliability=JobReliability.DURABLE,
    recovery=JobRecovery(
        fact="due notification_email_deliveries rows",
        trigger="direct enqueue and 10-second recovery schedule",
    ),
)
DISPATCH_NOTIFICATION_EMAILS_SCHEDULE = JobRef(
    name="cron:dispatch_notification_emails",
    queue=QueueName.CORE,
    workload=JobWorkload.DELIVERY,
    reliability=JobReliability.DURABLE,
    recovery=JobRecovery(
        fact="due notification_email_deliveries rows",
        trigger="10-second core schedule",
    ),
)

DELIVER_NOTIFICATION_OUTBOX = JobRef(
    name="deliver_notification_outbox",
    queue=QueueName.CORE,
    workload=JobWorkload.DELIVERY,
    reliability=JobReliability.DURABLE,
    recovery=JobRecovery(fact="notification_outbox row", trigger="10-second recovery schedule"),
)
RECOVER_NOTIFICATION_EVENTS_SCHEDULE = JobRef(
    name="cron:recover_notification_events",
    queue=QueueName.CORE,
    workload=JobWorkload.DELIVERY,
    reliability=JobReliability.DURABLE,
    recovery=JobRecovery(fact="notification_outbox row", trigger="10-second recovery schedule"),
)


def notification_outbox_job_id(event_id: object) -> str:
    """One delivery job per outbox event, whichever fleet wakes it."""
    return f"notification-outbox:{event_id}"


async def wake_notification_outbox(event_ids: Iterable[UUID]) -> None:
    """Deliver committed outbox events now instead of on the next recovery sweep."""
    for event_id in event_ids:
        try:
            await enqueue_job_reconnecting(
                DELIVER_NOTIFICATION_OUTBOX,
                str(event_id),
                _job_id=notification_outbox_job_id(event_id),
            )
        except Exception:
            logger.opt(exception=True).warning(
                "Notification wakeup deferred to the outbox sweep", event_id=str(event_id)
            )


NOTIFICATION_JOB_REFS = (
    DELIVER_NOTIFICATION_OUTBOX,
    DELIVER_PUSH_NOTIFICATION,
    SEND_NOTIFICATION_EMAIL,
    SEND_NOTIFICATION_DIGEST,
    DISPATCH_NOTIFICATION_EMAILS,
)
NOTIFICATION_SCHEDULED_JOB_REFS = (
    DISPATCH_NOTIFICATION_EMAILS_SCHEDULE,
    RECOVER_NOTIFICATION_EVENTS_SCHEDULE,
)
