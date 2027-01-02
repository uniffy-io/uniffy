import type {
  CalendarEvent,
  RecurrenceConfig,
  RecurrenceEditScope,
} from "@/features/calendar/types";
import {
  addDaysToKey,
  clockOf,
  daysBetween,
  eventZone,
  instantAtClock,
  instantDayKey,
} from "@/features/calendar/utils/dateUtils";
import { spanOf } from "@/features/calendar/utils/eventTimes";
import type { EventSpan } from "@/features/calendar/utils/eventTimes";
import { firstDayMovedTo, ruleFrom, ruleMovedTo } from "@/features/calendar/utils/recurrence";

type Series = Pick<CalendarEvent, "startTime" | "endTime" | "isAllDay" | "timezone" | "recurrence">;

interface SeriesEdit {
  startTime?: string;
  endTime?: string;
  isAllDay?: boolean;
  recurrence?: RecurrenceConfig;
  recurrenceEditScope?: RecurrenceEditScope;
  occurrenceDate?: string;
}

/** The day a series is counted from, which is how the server names its first event. */
export function firstOccurrenceDate(series: Pick<Series, "startTime" | "timezone">): string {
  return instantDayKey(series.startTime, eventZone(series));
}

/** The first event carries no date of its own, and an edit from it on is one of the whole series. */
export function seriesReach(
  event: Pick<CalendarEvent, "startTime" | "timezone" | "occurrenceDate">,
  scope: RecurrenceEditScope,
): { recurrenceEditScope: RecurrenceEditScope; occurrenceDate: string } {
  return {
    recurrenceEditScope:
      scope === "this_and_following" && !event.occurrenceDate ? "all_events" : scope,
    occurrenceDate: event.occurrenceDate ?? firstOccurrenceDate(event),
  };
}

/** One day at the hour and with the length of the first one, which is how the server repeats it. */
function occurrenceSpan(series: Series, occurrenceDate: string): EventSpan {
  const first = spanOf(series);
  const zone = eventZone(series);
  if (occurrenceDate === firstOccurrenceDate(series)) return first;
  const start = instantAtClock(occurrenceDate, clockOf(first.start, zone), zone);
  return { start, end: new Date(start.getTime() + first.end.getTime() - first.start.getTime()) };
}

/**
 * The server keeps a series as its first event and a rule, so an edit made on a later day becomes
 * the same move of both.
 */
export function editOfSeries<Edit extends SeriesEdit>(series: Series, edit: Edit): Edit {
  const { occurrenceDate, recurrenceEditScope: scope } = edit;
  const reachesFurther = scope === "all_events" || scope === "this_and_following";
  if (!occurrenceDate || !reachesFurther || (!edit.startTime && !edit.endTime)) return edit;

  const zone = eventZone(series);
  const opened = occurrenceSpan(series, occurrenceDate);
  const next = {
    start: edit.startTime ? new Date(edit.startTime) : opened.start,
    end: edit.endTime ? new Date(edit.endTime) : opened.end,
  };
  const toKey = instantDayKey(next.start, zone);
  const first = spanOf(series);
  const firstKey = firstOccurrenceDate(series);
  const rule =
    scope === "all_events"
      ? series.recurrence
      : ruleFrom(series.recurrence, firstKey, occurrenceDate);
  const recurrence = edit.recurrence ?? ruleMovedTo(rule, occurrenceDate, toKey, zone);
  if (scope === "this_and_following") return { ...edit, recurrence };

  const nextFirstKey = firstDayMovedTo(series.recurrence, firstKey, occurrenceDate, toKey);
  const startMoved = next.start.getTime() !== opened.start.getTime();
  const start = startMoved
    ? instantAtClock(nextFirstKey, clockMoved(first.start, opened.start, next.start, zone), zone)
    : first.start;

  const isAllDay = edit.isAllDay ?? series.isAllDay;
  const endMovedAlone =
    daysBetween(instantDayKey(opened.end, zone), instantDayKey(next.end, zone)) -
    daysBetween(occurrenceDate, toKey);
  const end =
    startMoved && !isAllDay
      ? new Date(start.getTime() + next.end.getTime() - next.start.getTime())
      : instantAtClock(
          addDaysToKey(
            instantDayKey(first.end, zone),
            daysBetween(firstKey, nextFirstKey) + endMovedAlone,
          ),
          clockMoved(first.end, opened.end, next.end, zone),
          zone,
        );

  return {
    ...edit,
    startTime: startMoved ? start.toISOString() : undefined,
    endTime: end.toISOString(),
    recurrence,
  };
}

/** An hour that stayed the same is taken from the series: the clocks can have changed on that day. */
function clockMoved(stored: Date, from: Date, to: Date, zone: string): string {
  const clock = clockOf(to, zone);
  return clock === clockOf(from, zone) ? clockOf(stored, zone) : clock;
}
