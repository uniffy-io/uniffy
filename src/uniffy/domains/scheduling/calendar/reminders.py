"""Occurrence-aware reminder anchoring for calendar events.

A reminder row is one `(event, user, minutes_before)` and its `scheduled_at`
always points at the NEXT occurrence that should remind. For recurring
masters the row rolls forward after firing instead of being marked sent, so
the row count stays flat while every occurrence reminds.
"""

from datetime import UTC, date, datetime, time, timedelta

from uniffy.core.models.calendar.event import CalendarEvent
from uniffy.domains.scheduling.calendar.recurrence import expand_recurrence, reach_of
from uniffy.domains.scheduling.calendar.series import is_recurring_master


def next_reminder_start(
    event: CalendarEvent,
    exception_dates: set[date],
    minutes_before: int,
    now: datetime,
    after_start: datetime | None = None,
) -> datetime | None:
    """Earliest occurrence start whose reminder instant is still in the future.

    ``after_start`` additionally requires the occurrence to start strictly
    after that instant, which rolls the row past the occurrence just reminded.
    None means the series has no further occurrence to remind for.
    """
    lead = timedelta(minutes=minutes_before)

    def qualifies(start: datetime) -> bool:
        return start - lead > now and (after_start is None or start > after_start)

    if not is_recurring_master(event):
        return event.start_time if qualifies(event.start_time) else None

    floor = max(now, event.start_time.astimezone(UTC), after_start or now)
    range_start = floor - timedelta(days=1)
    # Each day that is gone pushes the next one further out.
    gone = sum(day >= range_start.date() for day in exception_dates)
    last = reach_of(
        (floor + lead).date(), event.recurrence_pattern, event.recurrence_config, gone + 2
    )
    occurrences = expand_recurrence(
        start_time=event.start_time,
        end_time=event.end_time,
        recurrence_pattern=event.recurrence_pattern,
        recurrence_config=event.recurrence_config,
        range_start=range_start,
        range_end=datetime.combine(last, time.max, UTC),
        exception_dates=exception_dates,
        timezone=event.timezone or "UTC",
    )
    occurrences.sort(key=lambda occ: occ.start_time)
    for occ in occurrences:
        if qualifies(occ.start_time):
            return occ.start_time
    return None
