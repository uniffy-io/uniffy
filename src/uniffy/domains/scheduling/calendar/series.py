"""The days of a series in order: where people see it start, and where each one goes in a move."""

from collections.abc import Collection, Set
from dataclasses import dataclass, replace
from datetime import date, datetime, timedelta
from typing import Protocol, Self

from uniffy.core.models.calendar.event import CalendarEvent
from uniffy.core.types import RecurrencePattern
from uniffy.domains.scheduling.calendar.occurrence_dates import clamped_day, month_of, weekdays_of
from uniffy.domains.scheduling.calendar.recurrence import (
    count_occurrences_through,
    interval_of,
    local_day,
    occurrence_start_for_date,
    reach_of,
    rule_dates,
)

_MONTHLY_RULES = (RecurrencePattern.MONTHLY, RecurrencePattern.YEARLY)
_WEEKLY_RULES = (RecurrencePattern.WEEKLY, RecurrencePattern.BIWEEKLY)
# A day later than this only moves along; finding its place in the order would take seconds.
_COUNTED_DAYS = 100 * 366


class _SeriesRow(Protocol):
    start_time: datetime
    end_time: datetime
    timezone: str
    is_all_day: bool
    recurrence_pattern: RecurrencePattern
    recurrence_config: dict | None


def is_recurring_master(event: CalendarEvent) -> bool:
    return event.recurrence_pattern != RecurrencePattern.NONE and event.recurrence_id is None


@dataclass(frozen=True, slots=True)
class Series:
    """A series the way its row keeps it: the first day and a rule."""

    start_time: datetime
    end_time: datetime
    timezone: str
    is_all_day: bool
    pattern: RecurrencePattern
    config: dict | None

    @classmethod
    def of(cls, row: _SeriesRow) -> Self:
        return cls(
            row.start_time,
            row.end_time,
            row.timezone or "UTC",
            row.is_all_day,
            row.recurrence_pattern,
            row.recurrence_config,
        )

    @property
    def first_day(self) -> date:
        return local_day(self.start_time, self.timezone)

    @property
    def length(self) -> timedelta:
        return self.end_time - self.start_time

    @property
    def interval(self) -> int:
        return interval_of(self.config)

    def span_on(self, day: date) -> tuple[datetime, datetime]:
        if day == self.first_day:
            return self.start_time, self.end_time
        start = occurrence_start_for_date(self.start_time, self.timezone, day)
        return start, start + self.length

    def days_between(self, since: date, last: date, *, endless: bool = False) -> list[date]:
        """The first day belongs to the series even when the rule skips it."""
        days = self._rule_days(since, last, endless=endless)
        if since <= self.first_day <= last and self.first_day not in days[:1]:
            days.insert(0, self.first_day)
        return days

    def _rule_days(self, since: date, last: date, *, endless: bool = False) -> list[date]:
        return rule_dates(
            self.first_day,
            self.pattern,
            self.config,
            self.timezone,
            since=since,
            through=last,
            endless=endless,
        )

    @property
    def skips_first_day(self) -> bool:
        return not self._rule_days(self.first_day, self.first_day, endless=True)

    def first_days(self, count: int, *, endless: bool = False) -> list[date]:
        last = reach_of(self.first_day, self.pattern, self.config, count + 1)
        return self.days_between(self.first_day, last, endless=endless)[:count]

    def holds(self, day: date) -> bool:
        return bool(self.days_between(day, day))

    def starting_on(self, day: date) -> Self:
        """What is left of the series from one of its days on."""
        if day == self.first_day:
            return self
        config = dict(self.config or {})
        if config.get("max_occurrences"):
            config["max_occurrences"] -= self.times_before(day)
        if self.pattern == RecurrencePattern.MONTHLY and not config.get("day_of_month"):
            # The day counted by can be past the end of the month the rest starts in.
            config["day_of_month"] = self.first_day.day
        start, end = self.span_on(day)
        return replace(self, start_time=start, end_time=end, config=config)

    def times_before(self, day: date) -> int:
        return count_occurrences_through(
            self.first_day, self.pattern, self.config, day - timedelta(days=1)
        )

    def rhythm(self) -> tuple[str, int, int]:
        """Series with the same rhythm have the same number of days in the same time."""
        days = len(weekdays_of(self.config)) or 1
        if self.pattern in _WEEKLY_RULES:
            weeks = 2 if self.pattern == RecurrencePattern.BIWEEKLY else 1
            return "week", self.interval * weeks, days
        if self.pattern == RecurrencePattern.DAILY:
            filtered = len(weekdays_of(self.config)) or 7
            if self.interval == 1:
                return "week", 1, filtered
            return "day", self.interval, filtered
        if self.pattern in _MONTHLY_RULES:
            months = 12 if self.pattern == RecurrencePattern.YEARLY else 1
            return "month", self.interval * months, 1
        return "once", 1, 1


def first_day_left(series: Series, exceptions: Set[date]) -> date | None:
    """The first day that still takes place, or None when every one is gone."""
    if series.first_day not in exceptions:
        return series.first_day
    days = series.first_days(len(exceptions) + 1)
    return next((day for day in days if day not in exceptions), None)


def seen_series(series: Series, exceptions: Set[date]) -> Series:
    """The series from its first day that still takes place, which is where people see it start.

    A series without such a day stays as it is.
    """
    day = first_day_left(series, exceptions)
    return series if day is None else series.starting_on(day)


def stored_series(before: Series, seen: Series, edited: Series, *, rule_edited: bool) -> Series:
    """An edit read from ``seen`` in terms of the row, which also counts the days before it."""
    if seen.first_day == before.first_day:
        return edited
    config = edited.config if rule_edited else before.config
    if rule_edited and config and config.get("max_occurrences"):
        missing = before.times_before(seen.first_day)
        config = {**config, "max_occurrences": config["max_occurrences"] + missing}
    first_day = _first_day_moved(before, seen, edited)
    start = occurrence_start_for_date(edited.start_time, edited.timezone, first_day)
    return replace(edited, start_time=start, end_time=start + edited.length, config=config)


def _first_day_moved(before: Series, seen: Series, edited: Series) -> date:
    days = edited.first_day - seen.first_day
    if not days or before.pattern not in _MONTHLY_RULES or edited.pattern not in _MONTHLY_RULES:
        return before.first_day + days
    # Months differ in length, so a day counted by the date moves to that date.
    target = (edited.config or {}).get("day_of_month") or edited.first_day.day
    months = _month_index(edited.first_day) - _month_index(seen.first_day)
    return clamped_day(*month_of(before.first_day, months), target)


def _month_index(day: date) -> int:
    return day.year * 12 + day.month


@dataclass(frozen=True, slots=True)
class MovedDay:
    day: date
    # False when the new rule leaves the day out.
    takes_place: bool


def moved_days(
    before: Series, after: Series, days: Collection[date], *, since: date | None = None
) -> dict[date, MovedDay]:
    """Where days of ``before`` are in ``after``, whose first day is the one that was on ``since``.

    With the same rhythm a day keeps its place in the order: the third stays the third. Another
    rhythm has other places, so a day then moves as far as the first one did. A day that would
    end up on one it has nothing to do with is left out of the answer, and so is every one when
    ``after`` does not repeat.
    """
    if not days or after.pattern == RecurrencePattern.NONE:
        return {}
    since = since or before.first_day
    shift = after.first_day - since
    same_rhythm = before.rhythm() == after.rhythm()
    counted = {day for day in days if (day - since).days <= _COUNTED_DAYS}
    ordered = _same_places(before, after, counted, since) if same_rhythm and counted else {}
    targets = {day: ordered.get(day, day + shift) for day in days}
    standing = {target for target in targets.values() if after.holds(target)}
    taken = set(ordered.values())
    moved: dict[date, MovedDay] = {}
    for day in sorted(days):
        target = targets[day]
        out_of_order = same_rhythm and day not in ordered
        if out_of_order and (target in taken or (day in counted and target in standing)):
            continue
        moved[day] = MovedDay(target, target in standing)
    return moved


def _same_places(
    before: Series, after: Series, days: Collection[date], since: date
) -> dict[date, date]:
    old = before.days_between(since, max(days), endless=True)
    if since not in old[:1]:
        return {}
    new = after.first_days(len(old) + 1, endless=True)
    if after.skips_first_day and not before.skips_first_day and len(old) > 1 and len(new) > 2:
        # The new rule can name a day right after the first one that no old day stands for.
        expected = old[1] + (after.first_day - since)
        if abs(new[2] - expected) < abs(new[1] - expected):
            del new[1]
    return {day: target for day, target in zip(old, new, strict=False) if day in days}
