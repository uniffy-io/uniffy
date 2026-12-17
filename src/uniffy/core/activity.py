"""Counts of rows updated per day over a short run of client-supplied local day starts."""

from collections.abc import Sequence
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import ColumnElement, DateTime, bindparam, func, select
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.errors import ValidationError

# A dashboard asks for two weeks; a month keeps the range scan bounded.
MAX_ACTIVITY_DAYS = 31
ACTIVITY_DAY = timedelta(days=1)
# Local days run 23 to 25 hours across a daylight saving change.
_MAX_ACTIVITY_DAY_GAP = timedelta(hours=25)


def require_activity_days(day_starts: Sequence[datetime]) -> None:
    """Consecutive day starts, so the counted range stays one bounded run of days."""
    if not day_starts:
        raise ValidationError("day_starts", "At least one day")
    if len(day_starts) > MAX_ACTIVITY_DAYS:
        raise ValidationError("day_starts", f"At most {MAX_ACTIVITY_DAYS} days")
    for earlier, later in zip(day_starts, day_starts[1:], strict=False):
        if not timedelta(0) < later - earlier <= _MAX_ACTIVITY_DAY_GAP:
            raise ValidationError("day_starts", "Days must be consecutive and ascending")


async def count_updates_by_day(
    session: AsyncSession,
    updated_at: Any,
    conditions: Sequence[ColumnElement[bool]],
    day_starts: Sequence[datetime],
) -> list[int]:
    """Rows matching `conditions` whose `updated_at` falls in each day, aligned with `day_starts`."""
    require_activity_days(day_starts)
    thresholds = bindparam(
        "day_starts",
        list(day_starts),
        type_=ARRAY(DateTime(timezone=True)),
    )
    # Bucket i holds day_starts[i - 1] up to the next start, so a local day of 23 or 25 hours
    # keeps its own length.
    day = func.width_bucket(updated_at, thresholds)
    query = (
        select(day.label("day"), func.count())
        .where(
            *conditions,
            updated_at >= day_starts[0],
            updated_at < day_starts[-1] + ACTIVITY_DAY,
        )
        .group_by(day)
    )
    counts = [0] * len(day_starts)
    for bucket, count in (await session.execute(query)).all():
        counts[bucket - 1] = count
    return counts
