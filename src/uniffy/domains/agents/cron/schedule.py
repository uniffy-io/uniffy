"""When a cron task runs next, and whether the person it runs as may act at all."""

from datetime import UTC, datetime
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from croniter import croniter
from sqlalchemy import ColumnElement, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.errors import ValidationError
from uniffy.core.models.agents.cron_task import AgentCronTask
from uniffy.core.models.login.organization import Organization
from uniffy.core.models.login.organization_member import OrganizationMember
from uniffy.core.models.login.user import User

MIN_INTERVAL_SECONDS = 300  # 5 minutes
_POSTPONE_BATCH = 500


def identity_can_run() -> ColumnElement[bool]:
    """The active membership every run needs, as a condition on the task row."""
    return (
        select(OrganizationMember.id)
        .join(User, User.id == OrganizationMember.user_id)
        .join(Organization, Organization.id == OrganizationMember.organization_id)
        .where(
            OrganizationMember.organization_id == AgentCronTask.organization_id,
            OrganizationMember.user_id == AgentCronTask.execution_user_id,
            OrganizationMember.is_active.is_(True),
            User.is_active.is_(True),
            Organization.deleted_at.is_(None),
            Organization.is_suspended.is_(False),
        )
        .correlate(AgentCronTask)
        .exists()
    )


async def postpone_blocked_tasks(session: AsyncSession) -> int:
    """Moves a due task whose execution user cannot act on to its next time. It is not a run and
    not a failure, and once the person is back the task waits for its schedule instead of
    catching up on the ones it missed.
    """
    now = datetime.now(UTC)
    due = (
        await session.execute(
            select(
                AgentCronTask.id,
                AgentCronTask.next_run_at,
                AgentCronTask.cron_expression,
                AgentCronTask.timezone,
            )
            .where(
                AgentCronTask.is_enabled.is_(True),
                AgentCronTask.is_deleted.is_(False),
                AgentCronTask.next_run_at <= now,
                ~identity_can_run(),
            )
            .order_by(AgentCronTask.next_run_at)
            .limit(_POSTPONE_BATCH)
        )
    ).all()
    for task_id, next_run_at, cron_expression, timezone in due:
        await session.execute(
            update(AgentCronTask)
            # An edit since the read has already set its own next run.
            .where(AgentCronTask.id == task_id, AgentCronTask.next_run_at == next_run_at)
            .values(
                next_run_at=compute_next_run(cron_expression, timezone),
                updated_at=AgentCronTask.updated_at,
            )
        )
    await session.commit()
    return len(due)


def validate_cron_expression(expr: str) -> None:
    """Validate a 5-field cron expression."""
    if not expr or not expr.strip():
        raise ValidationError("cron_expression", "Cron expression cannot be empty")

    if not croniter.is_valid(expr):
        raise ValidationError("cron_expression", f"Invalid cron expression: {expr}")


def validate_minimum_interval(expr: str) -> None:
    """Enforce the 5-minute minimum interval on cron expressions."""
    now = datetime.now(UTC)
    cron = croniter(expr, now)
    first = cron.get_next(datetime)
    second = cron.get_next(datetime)
    interval = (second - first).total_seconds()

    if interval < MIN_INTERVAL_SECONDS:
        raise ValidationError(
            "cron_expression",
            f"Minimum interval is 5 minutes. This schedule runs every {int(interval)} seconds.",
        )


def validate_timezone(tz: str) -> None:
    """Validate an IANA timezone identifier."""
    try:
        ZoneInfo(tz)
    except (ZoneInfoNotFoundError, KeyError) as exc:
        raise ValidationError("timezone", f"Invalid timezone: {tz}") from exc


def compute_next_run(
    cron_expression: str,
    timezone: str,
    after: datetime | None = None,
) -> datetime:
    """Compute the next run time for a cron expression, returned in UTC."""
    tz = ZoneInfo(timezone)
    base = after or datetime.now(UTC)
    base_local = base.astimezone(tz)
    cron = croniter(cron_expression, base_local)
    next_local = cron.get_next(datetime)
    return next_local.astimezone(UTC)
