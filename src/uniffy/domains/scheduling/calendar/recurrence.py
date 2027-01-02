"""Recurrence rules on the clock of the event: checking, bounding and expanding them."""

from collections.abc import Set
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from uniffy.core.errors import ValidationError
from uniffy.core.models.shared import RecurrencePattern
from uniffy.domains.scheduling.calendar.occurrence_dates import WEEKDAY_NUMBERS, generate_dates

OCCURRENCE_ID_SEPARATOR = "__occurrence__"
MAX_INTERVAL = 999

# The longest gap one step of a rule can leave between two of its days.
_STEP_DAYS = {
    RecurrencePattern.DAILY: 7,
    RecurrencePattern.WEEKLY: 7,
    RecurrencePattern.BIWEEKLY: 14,
    RecurrencePattern.MONTHLY: 31,
    RecurrencePattern.YEARLY: 366,
}
# A year short of the last date there is, so a day after it still has a place to be.
_LAST_DAY = date(9998, 12, 31)


@dataclass
class OccurrenceInstance:
    """A single expanded occurrence of a recurring event."""

    occurrence_date: date
    start_time: datetime
    end_time: datetime


def check_rule(config: dict) -> None:
    """Refuse a rule no calendar could show. Files and feeds do not pass here, so readers cope."""
    limits = {"interval": (1, MAX_INTERVAL), "day_of_month": (1, 31), "max_occurrences": (1, None)}
    for name, (lowest, highest) in limits.items():
        value = config.get(name)
        if value is None:
            continue
        if not isinstance(value, int) or value < lowest or (highest and value > highest):
            reach = f"from {lowest} to {highest}" if highest else f"from {lowest} on"
            raise ValidationError("recurrence", f"{name} has to be a whole number {reach}")
    try:
        RecurrencePattern(config.get("pattern") or RecurrencePattern.NONE)
        recurrence_end_date(config, "UTC")
        unknown_days = set(config.get("days_of_week") or []) - WEEKDAY_NUMBERS.keys()
    except (ValueError, TypeError) as exc:
        raise ValidationError("recurrence", "pattern or end_date cannot be read") from exc
    if unknown_days:
        raise ValidationError("recurrence", "days_of_week has to name days from MONDAY to SUNDAY")


def interval_of(recurrence_config: dict | None) -> int:
    return max(1, (recurrence_config or {}).get("interval", 1))


def reach_of(
    start: date, pattern: RecurrencePattern, recurrence_config: dict | None, count: int
) -> date:
    """The day by which a rule has named ``count`` more days after ``start``, unless it ends."""
    days = _STEP_DAYS.get(pattern, 1) * interval_of(recurrence_config) * count
    return start + timedelta(days=min(days, max(0, (_LAST_DAY - start).days)))


def resolve_event_zone(timezone: str) -> ZoneInfo:
    """Invalid stored zones degrade to UTC instead of failing every expansion."""
    try:
        return ZoneInfo(timezone)
    except KeyError, ValueError, OSError:
        # OSError: a name too long for the filesystem the zone database lives on.
        return ZoneInfo("UTC")


def recurrence_end_date(recurrence_config: dict | None, timezone: str) -> date | None:
    """Resolve the series end bound to a date in the EVENT's timezone.

    The bound is stored as an instant (isoformat string) but compared against
    occurrence dates computed in the event's own zone; reading the instant's
    UTC date instead shifts the cut by a day near a UTC date boundary.
    Date-only and naive values are taken verbatim.
    """
    raw_end = (recurrence_config or {}).get("end_date")
    if not raw_end:
        return None
    if isinstance(raw_end, str):
        raw_end = datetime.fromisoformat(raw_end)
    if isinstance(raw_end, datetime):
        if raw_end.tzinfo is not None:
            return raw_end.astimezone(resolve_event_zone(timezone)).date()
        return raw_end.date()
    if isinstance(raw_end, date):
        return raw_end
    return None


def series_end_bound(occurrence_date: date, timezone: str) -> str:
    """Instant closing a series immediately before ``occurrence_date``.

    The last instant of the preceding day in the event's zone, so
    ``recurrence_end_date`` resolves it back to ``occurrence_date - 1`` and
    clients render the intended local day rather than a UTC-midnight shift.
    """
    tz = resolve_event_zone(timezone)
    cut_local = datetime(
        occurrence_date.year, occurrence_date.month, occurrence_date.day, tzinfo=tz
    ) - timedelta(seconds=1)
    return cut_local.astimezone(ZoneInfo("UTC")).isoformat()


def rule_dates(
    first_day: date,
    pattern: RecurrencePattern,
    recurrence_config: dict | None,
    timezone: str,
    *,
    since: date,
    through: date,
    endless: bool = False,
) -> list[date]:
    """The days the rule names. ``endless`` reads the rule as if it had no end."""
    config = recurrence_config or {}
    return generate_dates(
        event_start_date=first_day,
        pattern=pattern,
        interval=interval_of(config),
        days_of_week=config.get("days_of_week"),
        day_of_month=config.get("day_of_month"),
        end_date=None if endless else recurrence_end_date(config, timezone),
        max_occurrences=None if endless else config.get("max_occurrences"),
        range_start=since,
        range_end=min(through, _LAST_DAY),
    )


def count_occurrences_through(
    event_start_date: date,
    pattern: RecurrencePattern,
    recurrence_config: dict | None,
    through: date,
) -> int:
    """Occurrences the series spends on or before ``through``, the master's own
    date included. Mirrors the expander's max-occurrence accounting, so
    cancelled exceptions still count.
    """
    config = recurrence_config or {}
    dates = generate_dates(
        event_start_date=event_start_date,
        pattern=pattern,
        interval=interval_of(config),
        days_of_week=config.get("days_of_week"),
        day_of_month=config.get("day_of_month"),
        end_date=None,
        max_occurrences=config.get("max_occurrences"),
        range_start=event_start_date,
        range_end=through,
    )
    return len(dates)


def occurrence_start_for_date(
    start_time: datetime, timezone: str, occurrence_date: date
) -> datetime:
    """Rebuild a start instant on ``occurrence_date`` preserving the event's
    LOCAL wall clock, so occurrences keep their hour across DST transitions.
    """
    tz = resolve_event_zone(timezone)
    local_start = start_time.astimezone(tz)
    occ_local = datetime(
        occurrence_date.year,
        occurrence_date.month,
        occurrence_date.day,
        local_start.hour,
        local_start.minute,
        local_start.second,
        tzinfo=tz,
    )
    return occ_local.astimezone(ZoneInfo("UTC"))


def local_day(moment: datetime, timezone: str) -> date:
    """The day of a moment on the clock of the event."""
    return moment.astimezone(resolve_event_zone(timezone)).date()


def expand_recurrence(
    start_time: datetime,
    end_time: datetime,
    recurrence_pattern: RecurrencePattern,
    recurrence_config: dict | None,
    range_start: datetime,
    range_end: datetime,
    exception_dates: Set[date] | None = None,
    timezone: str = "UTC",
) -> list[OccurrenceInstance]:
    """Every day of a series whose ``[start, end)`` overlaps ``[range_start, range_end)``, the
    first one included, on the event's local wall clock across DST.

    A day in ``exception_dates`` was cancelled or has a row of its own. That holds for the first
    day too, so callers never add the series row themselves.
    """
    first_day = local_day(start_time, timezone)
    duration = end_time - start_time

    # Occurrence dates live in the event's LOCAL zone while the range bounds
    # are UTC instants: a boundary occurrence can sit on the neighbouring
    # local date. Widen the date window by a day each side and clip on
    # instants below.
    days = rule_dates(
        first_day,
        recurrence_pattern,
        recurrence_config,
        timezone,
        since=range_start.date() - timedelta(days=1),
        through=range_end.date() + timedelta(days=1),
    )

    exceptions = exception_dates or set()
    results: list[OccurrenceInstance] = []
    for day in sorted({first_day, *days}):
        if day in exceptions:
            continue
        start = (
            start_time if day == first_day else occurrence_start_for_date(start_time, timezone, day)
        )
        end = start + duration
        if start >= range_end or end <= range_start:
            continue
        results.append(OccurrenceInstance(occurrence_date=day, start_time=start, end_time=end))
    return results
