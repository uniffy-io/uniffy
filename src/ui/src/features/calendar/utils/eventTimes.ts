import type { CalendarEvent } from "@/features/calendar/types";
import {
  daysBetween,
  displayParts,
  eventDayKey,
  eventZone,
  instantDayKey,
  instantFromDisplayParts,
  shiftDays,
} from "@/features/calendar/utils/dateUtils";
import { getEffectiveTimeZone } from "@/shared/utils/timezone";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const SHORTEST_MS = 30 * MINUTE_MS;

type TimedEvent = Pick<CalendarEvent, "startTime" | "endTime" | "isAllDay" | "timezone">;

export interface EventSpan {
  start: Date;
  end: Date;
}

export interface EventTimes {
  startTime: string;
  endTime: string;
}

export function spanOf(event: Pick<CalendarEvent, "startTime" | "endTime">): EventSpan {
  return { start: new Date(event.startTime), end: new Date(event.endTime) };
}

function timesOf({ start, end }: EventSpan): EventTimes {
  return { startTime: start.toISOString(), endTime: end.toISOString() };
}

/** An all-day event keeps its dates for every viewer, so its own zone names them. */
export function readingZone(event: Pick<CalendarEvent, "isAllDay" | "timezone">): string {
  return event.isAllDay ? eventZone(event) : getEffectiveTimeZone();
}

/** The real length stays, also over a night the clocks change. */
export function startingAt(event: TimedEvent, start: Date): EventTimes {
  const span = spanOf(event);
  const length = Math.max(0, span.end.getTime() - span.start.getTime());
  return timesOf({ start, end: new Date(start.getTime() + length) });
}

export function startingOnDay(event: TimedEvent, dayKey: string): EventTimes {
  const zone = readingZone(event);
  const { start, end } = spanOf(event);
  const days = daysBetween(eventDayKey(event), dayKey);
  const moved = shiftDays(start, days, zone);
  // Whole days count on the calendar, or a change of the clocks would add an hour to them.
  return event.isAllDay
    ? timesOf({ start: moved, end: shiftDays(end, days, zone) })
    : startingAt(event, moved);
}

export function startingAtClock(event: TimedEvent, hours: number, minutes: number): EventTimes {
  const zone = readingZone(event);
  const { start, end } = spanOf(event);
  const moved = instantFromDisplayParts(instantDayKey(start, zone), hours, minutes, zone);
  // The form shows the end of an all-day event with a date of its own, so only a clash moves it.
  if (event.isAllDay && end > moved) return timesOf({ start: moved, end });
  return event.isAllDay ? endingAfter(moved, moved) : startingAt(event, moved);
}

export function endingOnDay(event: TimedEvent, dayKey: string): EventTimes {
  const zone = readingZone(event);
  const { start, end } = spanOf(event);
  const { hours, minutes } = displayParts(end, zone);
  return endingAfter(start, instantFromDisplayParts(dayKey, hours, minutes, zone));
}

export function endingAtClock(event: TimedEvent, hours: number, minutes: number): EventTimes {
  const zone = readingZone(event);
  const { start, end } = spanOf(event);
  const on = (dayKey: string) => instantFromDisplayParts(dayKey, hours, minutes, zone);
  const startKey = instantDayKey(start, zone);
  if (event.isAllDay || end.getTime() - start.getTime() >= DAY_MS) {
    return endingAfter(start, on(instantDayKey(end, zone)));
  }
  // The form shows one date for a timed event, so an hour before the start is one of the next day.
  const sameDay = on(startKey);
  return timesOf({ start, end: sameDay > start ? sameDay : shiftDays(sameDay, 1, zone) });
}

function endingAfter(start: Date, end: Date): EventTimes {
  return timesOf({ start, end: end > start ? end : new Date(start.getTime() + SHORTEST_MS) });
}
