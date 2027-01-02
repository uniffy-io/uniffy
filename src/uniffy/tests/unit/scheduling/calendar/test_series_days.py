"""Which days a series has, where people see it start, and where a day goes when the series moves."""

from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from uniffy.core.models.shared import DayOfWeek, RecurrencePattern
from uniffy.domains.scheduling.calendar.recurrence import expand_recurrence
from uniffy.domains.scheduling.calendar.series import (
    Series,
    moved_days,
    seen_series,
    stored_series,
)

SOFIA = "Europe/Sofia"
NEW_YORK = "America/New_York"
MONDAY = date(2031, 1, 6)
MON, TUE, WED, THU, FRI, SAT, SUN = (day.value for day in DayOfWeek)
WEEKLY, BIWEEKLY = RecurrencePattern.WEEKLY, RecurrencePattern.BIWEEKLY
DAILY, MONTHLY, YEARLY = (
    RecurrencePattern.DAILY,
    RecurrencePattern.MONTHLY,
    RecurrencePattern.YEARLY,
)


def series(
    first: date, pattern: RecurrencePattern, *, hour: int = 10, zone: str = SOFIA, **rule
) -> Series:
    start = datetime(first.year, first.month, first.day, hour, tzinfo=ZoneInfo(zone))
    return Series(
        start_time=start.astimezone(UTC),
        end_time=start.astimezone(UTC) + timedelta(hours=1),
        timezone=zone,
        is_all_day=False,
        pattern=pattern,
        config={"interval": 1, **rule},
    )


def expanded(of: Series, exceptions: set[date] | None = None, days: int = 21) -> list[date]:
    return [
        occurrence.occurrence_date
        for occurrence in expand_recurrence(
            of.start_time,
            of.end_time,
            of.pattern,
            of.config,
            of.start_time - timedelta(days=1),
            of.start_time + timedelta(days=days),
            exception_dates=exceptions,
            timezone=of.timezone,
        )
    ]


def places(before: Series, after: Series, count: int = 12) -> None:
    """Every day keeps its number in the order."""
    old, new = before.first_days(count), after.first_days(count)
    assert {day: moved.day for day, moved in moved_days(before, after, old).items()} == dict(
        zip(old, new, strict=True)
    )


class TestFirstDay:
    def test_it_is_a_day_like_the_others(self) -> None:
        weekly = series(MONDAY, WEEKLY)
        weeks = [MONDAY + timedelta(weeks=week) for week in range(3)]

        assert expanded(weekly) == weeks
        assert expanded(weekly, {MONDAY}) == weeks[1:]

    def test_it_is_the_date_on_the_clock_of_the_event(self) -> None:
        late = series(MONDAY, WEEKLY, hour=23, zone=NEW_YORK)
        assert late.start_time.date() == MONDAY + timedelta(days=1)

        assert expanded(late, {MONDAY})[0] == MONDAY + timedelta(weeks=1)
        assert expanded(late, {MONDAY + timedelta(days=1)})[0] == MONDAY

    def test_a_rule_that_skips_it_still_starts_with_it(self) -> None:
        on_fridays = series(MONDAY, WEEKLY, days_of_week=[FRI])
        friday = MONDAY + timedelta(days=4)

        assert on_fridays.skips_first_day
        assert on_fridays.first_days(3) == [MONDAY, friday, friday + timedelta(weeks=1)]
        assert expanded(on_fridays, {MONDAY})[0] == friday

    def test_an_event_that_does_not_repeat_has_only_it(self) -> None:
        assert expanded(series(MONDAY, RecurrencePattern.NONE)) == [MONDAY]


class TestWhereASeriesStarts:
    def test_on_its_first_day_that_takes_place(self) -> None:
        weekly = series(MONDAY, WEEKLY, max_occurrences=5)
        gone = {MONDAY, MONDAY + timedelta(weeks=1), MONDAY + timedelta(weeks=3)}

        seen = seen_series(weekly, gone)

        assert seen.first_day == MONDAY + timedelta(weeks=2)
        assert seen.config == {"interval": 1, "max_occurrences": 3}
        assert seen.first_days(9) == weekly.first_days(9)[2:]

    def test_unchanged_while_the_first_one_stands(self) -> None:
        weekly = series(MONDAY, WEEKLY)
        assert seen_series(weekly, {MONDAY + timedelta(weeks=1)}) is weekly

    def test_unchanged_when_no_day_is_left(self) -> None:
        twice = series(MONDAY, WEEKLY, max_occurrences=2)
        assert seen_series(twice, {MONDAY, MONDAY + timedelta(weeks=1)}) is twice

    def test_a_month_that_is_too_short_keeps_the_day_of_the_rule(self) -> None:
        monthly = series(date(2031, 1, 31), MONTHLY)

        seen = seen_series(monthly, {date(2031, 1, 31)})

        assert seen.first_days(3) == [date(2031, 2, 28), date(2031, 3, 31), date(2031, 4, 30)]

    def test_the_hour_stays_over_summer_time(self) -> None:
        monthly = series(date(2031, 3, 15), MONTHLY)
        seen = seen_series(monthly, {date(2031, 3, 15)})
        assert seen.start_time.astimezone(ZoneInfo(SOFIA)).hour == 10
        assert seen.length == timedelta(hours=1)


class TestAnEditReadFromTheSeenStart:
    @pytest.mark.parametrize("shift", [-3, 1, 7, 10])
    def test_days_before_it_move_the_same_way(self, shift: int) -> None:
        before = series(MONDAY, WEEKLY, max_occurrences=6)
        seen = seen_series(before, {MONDAY, MONDAY + timedelta(weeks=1)})
        edited = series(seen.first_day + timedelta(days=shift), WEEKLY, **{"max_occurrences": 4})

        stored = stored_series(before, seen, edited, rule_edited=True)

        assert stored.first_day == MONDAY + timedelta(days=shift)
        assert stored.config["max_occurrences"] == 6
        assert stored.first_days(9)[2:] == edited.first_days(9)

    def test_monthly_over_the_end_of_a_month(self) -> None:
        before = series(date(2031, 1, 31), MONTHLY)
        seen = seen_series(before, {date(2031, 1, 31)})
        edited = series(date(2031, 3, 2), MONTHLY, day_of_month=2)

        stored = stored_series(before, seen, edited, rule_edited=True)

        assert stored.first_days(3) == [date(2031, 2, 2), date(2031, 3, 2), date(2031, 4, 2)]

    def test_a_new_hour_leaves_the_rule_alone(self) -> None:
        before = series(MONDAY, WEEKLY, max_occurrences=6)
        seen = seen_series(before, {MONDAY})
        edited = series(seen.first_day, WEEKLY, hour=16, max_occurrences=5)

        stored = stored_series(before, seen, edited, rule_edited=False)

        assert stored.config is before.config
        assert stored.first_day == MONDAY
        assert stored.start_time.astimezone(ZoneInfo(SOFIA)).hour == 16


class TestWhereADayGoes:
    @pytest.mark.parametrize("shift", [-6, -1, 1, 3, 7, 9])
    @pytest.mark.parametrize("interval", [1, 2])
    def test_on_every_weekday_the_third_stays_the_third(self, shift: int, interval: int) -> None:
        names = [day.value for day in DayOfWeek]
        days = [MON, THU, SUN]
        turned = [names[(names.index(day) + shift) % 7] for day in days]
        places(
            series(MONDAY, WEEKLY, interval=interval, days_of_week=days),
            series(MONDAY + timedelta(days=shift), WEEKLY, interval=interval, days_of_week=turned),
        )

    @pytest.mark.parametrize(
        ("before", "after"),
        [
            (
                series(date(2030, 11, 25), MONTHLY, day_of_month=25),
                series(date(2030, 12, 2), MONTHLY, day_of_month=2),
            ),
            (
                series(date(2031, 1, 31), MONTHLY, day_of_month=31),
                series(date(2031, 2, 2), MONTHLY, day_of_month=2),
            ),
            (
                series(date(2031, 1, 15), MONTHLY, day_of_month=15),
                series(date(2031, 1, 31), MONTHLY, day_of_month=31),
            ),
            (series(date(2028, 2, 29), YEARLY), series(date(2028, 3, 1), YEARLY)),
            (
                series(MONDAY, DAILY, interval=3),
                series(MONDAY + timedelta(days=2), DAILY, interval=3),
            ),
            (
                series(MONDAY, WEEKLY, days_of_week=[MON, WED]),
                series(MONDAY, WEEKLY, days_of_week=[MON, FRI]),
            ),
            (
                series(MONDAY, WEEKLY, interval=2),
                series(MONDAY + timedelta(days=1), BIWEEKLY),
            ),
            (
                series(MONDAY, DAILY, days_of_week=[MON, TUE, WED, THU, FRI]),
                series(MONDAY + timedelta(days=1), WEEKLY, days_of_week=[TUE, WED, THU, FRI, SAT]),
            ),
        ],
        ids=[
            "monthly-into-next-month",
            "day-31",
            "to-day-31",
            "leap-day",
            "every-third-day",
            "one-of-two-weekdays",
            "two-names-for-one-rule",
            "workdays",
        ],
    )
    def test_with_the_same_rhythm_it_keeps_its_place(self, before: Series, after: Series) -> None:
        places(before, after)

    def test_another_rhythm_keeps_the_dates_the_new_rule_still_has(self) -> None:
        second, third = MONDAY + timedelta(weeks=1), MONDAY + timedelta(weeks=2)

        moved = moved_days(series(MONDAY, WEEKLY), series(MONDAY, BIWEEKLY), [second, third])

        assert [(moved[day].day, moved[day].takes_place) for day in (second, third)] == [
            (second, False),
            (third, True),
        ]

    def test_another_rhythm_on_another_day_moves_the_dates_along(self) -> None:
        third = MONDAY + timedelta(weeks=2)
        tuesday = timedelta(days=1)

        moved = moved_days(series(MONDAY, WEEKLY), series(MONDAY + tuesday, BIWEEKLY), [third])

        assert (moved[third].day, moved[third].takes_place) == (third + tuesday, True)

    @pytest.mark.parametrize(
        ("first", "was", "becomes", "shift"),
        [(MONDAY, MON, TUE, 1), (MONDAY + timedelta(2), WED, MON, -2)],
    )
    def test_a_weekday_changed_in_the_rule_alone_keeps_the_week(
        self, first: date, was: str, becomes: str, shift: int
    ) -> None:
        before = series(first, WEEKLY, days_of_week=[was])
        after = series(first, WEEKLY, days_of_week=[becomes])
        later = [first + timedelta(weeks=week) for week in range(1, 5)]

        moved = moved_days(before, after, later)

        assert [moved[day].day for day in later] == [day + timedelta(days=shift) for day in later]

    def test_past_an_earlier_end_it_keeps_its_day_for_later(self) -> None:
        fourth = MONDAY + timedelta(weeks=3)
        before = series(MONDAY, WEEKLY)

        for bound in ({"max_occurrences": 2}, {"end_date": "2031-01-20"}):
            moved = moved_days(before, series(MONDAY, WEEKLY, **bound), [fourth])
            assert (moved[fourth].day, moved[fourth].takes_place) == (fourth, False)

    def test_a_date_outside_the_series_never_takes_a_day_of_it(self) -> None:
        """An import can name dates the rule does not have."""
        stray = MONDAY + timedelta(days=2)
        before = series(MONDAY, WEEKLY, days_of_week=[MON, TUE])
        after = series(MONDAY + timedelta(days=5), WEEKLY, days_of_week=[SAT, SUN])

        moved = moved_days(before, after, [stray, MONDAY + timedelta(days=7)])

        assert moved[MONDAY + timedelta(days=7)].day == MONDAY + timedelta(days=12)
        assert stray not in moved or not moved[stray].takes_place

    def test_days_after_a_split_count_from_the_new_first_day(self) -> None:
        before = series(MONDAY, WEEKLY, max_occurrences=8)
        split = MONDAY + timedelta(weeks=2)
        after = series(split + timedelta(days=1), WEEKLY, max_occurrences=6)
        fifth = MONDAY + timedelta(weeks=4)

        moved = moved_days(before, after, [split, fifth], since=split)

        assert moved[split].day == after.first_day
        assert (moved[fifth].day, moved[fifth].takes_place) == (fifth + timedelta(days=1), True)

    def test_a_day_beyond_any_plan_moves_along_without_being_counted(self) -> None:
        """Counting to it one day at a time would hold the server up for seconds."""
        before = series(date(1970, 1, 5), DAILY)
        far = date(9990, 1, 1)
        after = series(before.first_day + timedelta(days=1), DAILY)

        assert before.holds(far)
        moved = moved_days(before, after, [far, MONDAY])

        assert (moved[far].day, moved[far].takes_place) == (far + timedelta(days=1), True)
        assert moved[MONDAY].day == MONDAY + timedelta(days=1)

    def test_nothing_moves_into_an_event_that_stops_repeating(self) -> None:
        before = series(MONDAY, WEEKLY)
        assert moved_days(before, series(MONDAY, RecurrencePattern.NONE), [MONDAY]) == {}

    def test_a_series_far_in_the_future_ends_before_the_calendar_does(self) -> None:
        last = series(date(9990, 1, 1), YEARLY)
        assert len(last.first_days(50)) < 50
        assert moved_days(last, series(date(9991, 1, 1), YEARLY), last.first_days(50))
