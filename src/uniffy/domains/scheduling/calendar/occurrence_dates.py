"""The dates a recurrence rule names inside a window, without a walk from the start of the series."""

import calendar as cal_mod
from datetime import date, timedelta

from uniffy.core.models.shared import DayOfWeek, RecurrencePattern

# As Python counts them, Monday being 0.
WEEKDAY_NUMBERS: dict[str, int] = {
    DayOfWeek.MONDAY.value: 0,
    DayOfWeek.TUESDAY.value: 1,
    DayOfWeek.WEDNESDAY.value: 2,
    DayOfWeek.THURSDAY.value: 3,
    DayOfWeek.FRIDAY.value: 4,
    DayOfWeek.SATURDAY.value: 5,
    DayOfWeek.SUNDAY.value: 6,
}


def weekdays_of(recurrence_config: dict | None) -> set[int]:
    """Weekday numbers a rule names, Monday being 0; empty when it names none."""
    names = (recurrence_config or {}).get("days_of_week") or []
    return {WEEKDAY_NUMBERS[name] for name in names if name in WEEKDAY_NUMBERS}


def generate_dates(
    event_start_date: date,
    pattern: RecurrencePattern,
    interval: int,
    days_of_week: list[str] | None,
    day_of_month: int | None,
    end_date: date | None,
    max_occurrences: int | None,
    range_start: date,
    range_end: date,
) -> list[date]:
    """The dates from ``range_start`` to ``range_end``, both included; ``max_occurrences`` counts
    from the first day of the series."""
    args = (end_date, max_occurrences, range_start, range_end)
    if pattern == RecurrencePattern.DAILY:
        return _expand_daily(event_start_date, interval, days_of_week, *args)
    elif pattern == RecurrencePattern.WEEKLY:
        return _expand_weekly(
            event_start_date,
            interval,
            days_of_week,
            *args,
        )
    elif pattern == RecurrencePattern.BIWEEKLY:
        return _expand_weekly(
            event_start_date,
            interval * 2,
            days_of_week,
            *args,
        )
    elif pattern == RecurrencePattern.MONTHLY:
        return _expand_monthly(
            event_start_date,
            interval,
            day_of_month,
            *args,
        )
    elif pattern == RecurrencePattern.YEARLY:
        return _expand_yearly(event_start_date, interval, *args)
    return []


def _ceil_div(numerator: int, denominator: int) -> int:
    return -(-numerator // denominator)


def month_of(start: date, offset: int) -> tuple[int, int]:
    """Calendar month ``offset`` months after the master's own month."""
    total = start.month - 1 + offset
    return start.year + total // 12, total % 12 + 1


def clamped_day(year: int, month: int, target_day: int) -> date:
    """The target day pulled back to the last of the month where it overflows."""
    return date(year, month, min(target_day, cal_mod.monthrange(year, month)[1]))


def _days_after(day: date, days: int) -> date:
    return date.fromordinal(min(day.toordinal() + days, date.max.toordinal()))


def _advance_month(year: int, month: int, interval: int) -> tuple[int, int]:
    month += interval
    if month > 12:
        year += (month - 1) // 12
        month = (month - 1) % 12 + 1
    return year, month


def _seek_daily(
    start: date,
    interval: int,
    allowed_weekdays: set[int] | None,
    range_start: date,
) -> tuple[date, int]:
    """Cursor at or after ``range_start``, plus the occurrences the series has
    already spent reaching it.

    Candidate dates form an arithmetic progression, so the cursor is computed.
    Walking to it instead would make a one-week request cost one step per
    interval elapsed since the master, which on a years-old series is thousands
    of steps for five dates.
    """
    if range_start <= start:
        return start, 0

    steps = _ceil_div((range_start - start).days, interval)
    cursor = _days_after(start, steps * interval)
    if allowed_weekdays is None:
        return cursor, steps
    if interval % 7 == 0:
        # Stepping in whole weeks never leaves the master's own weekday.
        return cursor, steps if start.weekday() in allowed_weekdays else 0

    # 7 is prime and the interval is not a multiple of it, so any seven
    # consecutive candidates cover every weekday exactly once.
    whole_cycles, remainder = divmod(steps, 7)
    spent = whole_cycles * len(allowed_weekdays)
    spent += sum(
        1 for step in range(remainder) if (start.weekday() + step * interval) % 7 in allowed_weekdays
    )
    return cursor, spent


def _seek_weekly(
    week_start: date,
    start: date,
    interval: int,
    target_days: list[int],
    range_start: date,
) -> tuple[date, int]:
    """Cursor week and occurrences already spent, computed rather than walked."""
    stride = 7 * interval
    # A week is worth visiting once its last day reaches the window.
    steps = _ceil_div((range_start - timedelta(days=6) - week_start).days, stride)
    if steps <= 0:
        return week_start, 0

    cursor = _days_after(week_start, steps * stride)
    # The master's own week counts only from the master onwards.
    first_week = sum(1 for day in target_days if week_start + timedelta(days=day) >= start)
    return cursor, first_week + (steps - 1) * len(target_days)


def _seek_monthly(
    start: date,
    interval: int,
    target_day: int,
    range_start: date,
) -> tuple[tuple[int, int], int]:
    """Cursor month and occurrences already spent, computed rather than walked."""
    months_ahead = (range_start.year - start.year) * 12 + (range_start.month - start.month)
    index = _ceil_div(months_ahead, interval) if months_ahead > 0 else 0
    year, month = month_of(start, index * interval)
    opens_in = (range_start.year, range_start.month)
    if index and (year, month) == opens_in and clamped_day(year, month, target_day) < range_start:
        # The cursor landed in the window's own month but before it opens; the
        # month after is already past it, so one step is always enough.
        index += 1
    if index == 0:
        return (start.year, start.month), 0

    # The master's month is skipped without counting when the target day falls
    # before the master itself.
    skipped = clamped_day(start.year, start.month, target_day) < start
    return month_of(start, index * interval), index - (1 if skipped else 0)


def _seek_yearly(start: date, interval: int, range_start: date) -> tuple[int, int]:
    """Cursor year and occurrences already spent, computed rather than walked."""
    years_ahead = range_start.year - start.year
    index = _ceil_div(years_ahead, interval) if years_ahead > 0 else 0
    year = start.year + index * interval
    if (
        index
        and year == range_start.year
        and clamped_day(year, start.month, start.day) < range_start
    ):
        index += 1
    if index == 0:
        return start.year, 0

    return start.year + index * interval, index


def _expand_daily(
    start: date,
    interval: int,
    days_of_week: list[str] | None,
    end_date: date | None,
    max_occurrences: int | None,
    range_start: date,
    range_end: date,
) -> list[date]:
    """Expand daily recurrence, optionally filtering by allowed days of the week."""
    # Build a set of allowed Python weekday numbers (0=Monday, 6=Sunday)
    # If all 7 days or no filter specified, allow all days
    allowed_weekdays: set[int] | None = None
    if days_of_week and len(days_of_week) < 7:
        allowed_weekdays = {WEEKDAY_NUMBERS[d] for d in days_of_week if d in WEEKDAY_NUMBERS}

    if end_date and end_date < range_start:
        return []

    results: list[date] = []
    current, count = _seek_daily(start, interval, allowed_weekdays, range_start)

    for ordinal in range(current.toordinal(), range_end.toordinal() + 1, interval):
        current = date.fromordinal(ordinal)
        if end_date and current > end_date:
            break
        if max_occurrences and count >= max_occurrences:
            break

        # Check if this day of week is allowed
        if allowed_weekdays is None or current.weekday() in allowed_weekdays:
            if current >= range_start:
                results.append(current)
            count += 1

    return results


def _expand_weekly(
    start: date,
    interval: int,
    days_of_week: list[str] | None,
    end_date: date | None,
    max_occurrences: int | None,
    range_start: date,
    range_end: date,
) -> list[date]:
    """Expand weekly recurrence with specific days of the week."""
    # Default to the event's start day if no days specified
    if days_of_week:
        target_days = sorted({WEEKDAY_NUMBERS.get(d, start.weekday()) for d in days_of_week})
    else:
        target_days = [start.weekday()]

    if end_date and end_date < range_start:
        return []

    results: list[date] = []

    # Find the start of the first week (Monday of the event's week)
    week_start = start - timedelta(days=start.weekday())
    current_week, count = _seek_weekly(week_start, start, interval, target_days, range_start)

    last_day = min(range_end, end_date) if end_date else range_end
    for week in range(current_week.toordinal(), last_day.toordinal() + 1, 7 * interval):
        current_week = date.fromordinal(week)
        for day_num in target_days:
            occ = current_week + timedelta(days=day_num)

            # Must be on or after the event start
            if occ < start:
                continue
            if occ > last_day:
                break
            if max_occurrences and count >= max_occurrences:
                break

            if occ >= range_start:
                results.append(occ)
            count += 1

        if max_occurrences and count >= max_occurrences:
            break

    return results


def _expand_monthly(
    start: date,
    interval: int,
    day_of_month: int | None,
    end_date: date | None,
    max_occurrences: int | None,
    range_start: date,
    range_end: date,
) -> list[date]:
    """Expand monthly recurrence, clamping to valid day of month."""
    target_day = day_of_month or start.day

    if end_date and end_date < range_start:
        return []

    results: list[date] = []
    (current_year, current_month), count = _seek_monthly(start, interval, target_day, range_start)

    while current_year <= range_end.year:
        occ = clamped_day(current_year, current_month, target_day)

        if occ < start:
            current_year, current_month = _advance_month(current_year, current_month, interval)
            continue

        if end_date and occ > end_date:
            break
        if max_occurrences and count >= max_occurrences:
            break
        if occ > range_end:
            break

        if occ >= range_start:
            results.append(occ)
        count += 1

        current_year, current_month = _advance_month(current_year, current_month, interval)

    return results


def _expand_yearly(
    start: date,
    interval: int,
    end_date: date | None,
    max_occurrences: int | None,
    range_start: date,
    range_end: date,
) -> list[date]:
    """Expand yearly recurrence, handling Feb 29 gracefully."""
    if end_date and end_date < range_start:
        return []

    results: list[date] = []
    current_year, count = _seek_yearly(start, interval, range_start)

    while current_year <= range_end.year:
        # Handle Feb 29 in non-leap years
        occ = clamped_day(current_year, start.month, start.day)

        if end_date and occ > end_date:
            break
        if max_occurrences and count >= max_occurrences:
            break
        if occ > range_end:
            break

        if occ >= range_start:
            results.append(occ)
        count += 1

        current_year += interval

    return results
