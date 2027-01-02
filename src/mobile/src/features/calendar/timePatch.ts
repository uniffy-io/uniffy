import { getEffectiveTimeZone } from "@core/datetimePrefs";
import type { SerializedEvent, SerializedRecurrence } from "@features/calendar/calendarSerializer";
import {
  allDaySpan,
  daysBetween,
  eventZone,
  shiftDays,
  spanDays,
  spanOf,
  startAt,
  timeInput,
} from "@features/calendar/eventTimes";
import type { EventSpan, StoredTimes } from "@features/calendar/eventTimes";
import { firstDayMovedTo } from "@features/calendar/recurrenceRule";
import { addDaysToKey } from "@shared/lib/days";
import { instantFromZonedWall, zonedDayKey } from "@shared/lib/zonedTime";

type TimeEdit = {
  /** The event as the server has it. For a series that is its first day. */
  stored: StoredTimes & Partial<Pick<SerializedEvent, "recurrence">>;
  /** What the form showed before anybody changed it. */
  opened: EventSpan;
  next: EventSpan & { isAllDay: boolean };
  /** The save writes the first day of the series, whichever day was open. */
  wholeSeries: boolean;
};

type TimePatch = { startTime?: string; endTime?: string; isAllDay?: boolean };

/** The part of an edit that is about time. What nobody changed is not in it. */
export function timePatch({ stored, opened, next, wholeSeries }: TimeEdit): TimePatch {
  const target = wholeSeries ? spanOf(stored) : opened;
  const { start, end } = editedSpan(
    stored,
    opened,
    next,
    target,
    wholeSeries ? stored.recurrence : undefined,
  );
  return {
    startTime: start.getTime() === target.start.getTime() ? undefined : start.toISOString(),
    endTime: end.getTime() === target.end.getTime() ? undefined : end.toISOString(),
    isAllDay: next.isAllDay === stored.isAllDay ? undefined : next.isAllDay,
  };
}

function editedSpan(
  stored: StoredTimes,
  opened: EventSpan,
  next: TimeEdit["next"],
  target: EventSpan,
  rule: SerializedRecurrence | undefined,
): EventSpan {
  const becomesAllDay = next.isAllDay && !stored.isAllDay;
  const startMoved = next.start.getTime() !== opened.start.getTime();
  if (!becomesAllDay && !startMoved && next.end.getTime() === opened.end.getTime()) return target;

  // An edit of the whole series can start from any of its days, so it moves the first one the same
  // way as the open one. Days and hour of a series are those on the clock of the event: read on
  // another clock they shift when only one of the two changes to summer time.
  const zone = becomesAllDay ? getEffectiveTimeZone() : eventZone(stored);
  const key = (instant: Date) => zonedDayKey(instant, zone);
  const targetKey = key(target.start);
  const startKey = firstDayMovedTo(rule, targetKey, key(opened.start), key(next.start));

  if (becomesAllDay) {
    const days = spanDays(next);
    const endKey = addDaysToKey(startKey, daysBetween(days.startKey, days.endKey));
    return allDaySpan({ startKey, endKey }, eventZone(stored));
  }
  if (target === opened) return next;
  if (next.isAllDay) {
    const moved = daysBetween(targetKey, startKey);
    const longer =
      daysBetween(key(opened.end), key(next.end)) - daysBetween(key(opened.start), key(next.start));
    return {
      start: shiftDays(target.start, moved, zone),
      end: shiftDays(target.end, moved + longer, zone),
    };
  }
  const start = startMoved
    ? instantFromZonedWall(startKey, timeInput(next.start, zone), zone)
    : target.start;
  return startAt(next, start);
}
