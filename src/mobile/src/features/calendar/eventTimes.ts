import { getEffectiveTimeZone } from "@core/datetimePrefs";
import type { SerializedEvent } from "@features/calendar/calendarSerializer";
import { addDaysToKey } from "@shared/lib/days";
import { instantFromZonedWall, pad2, zonedDayKey, zonedParts } from "@shared/lib/zonedTime";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

export type EventSpan = { start: Date; end: Date };
type EventDays = { startKey: string; endKey: string };
export type StoredTimes = Pick<SerializedEvent, "startTime" | "endTime" | "isAllDay" | "timezone">;

export function nextHalfHour(date: Date): Date {
  const next = new Date(date);
  next.setMinutes(next.getMinutes() <= 30 ? 30 : 60, 0, 0);
  return next;
}

/** "14:30" on the clock of a zone, never the one of the phone. */
export function timeInput(instant: Date, timeZone?: string): string {
  const { hour, minute } = zonedParts(instant, timeZone);
  return `${pad2(hour)}:${pad2(minute)}`;
}

/** The zone an event was made in. A server can hold a name this phone does not know. */
export function eventZone({ timezone }: Pick<StoredTimes, "timezone">): string {
  if (!timezone) return getEffectiveTimeZone();
  try {
    zonedParts(new Date(0), timezone);
    return timezone;
  } catch {
    return getEffectiveTimeZone();
  }
}

/** Days a span covers. An end on midnight belongs to the day before. */
export function spanDays({ start, end }: EventSpan, timeZone?: string): EventDays {
  const last = new Date(Math.max(start.getTime(), end.getTime() - 1));
  return { startKey: zonedDayKey(start, timeZone), endKey: zonedDayKey(last, timeZone) };
}

export function spanOf(event: Pick<StoredTimes, "startTime" | "endTime">): EventSpan {
  return { start: new Date(event.startTime), end: new Date(event.endTime || event.startTime) };
}

/** An all-day event keeps its dates for every reader, so its own zone names them. */
export function eventDays(event: StoredTimes): EventDays {
  return spanDays(spanOf(event), event.isAllDay ? eventZone(event) : undefined);
}

/** The day a series is counted from, which is how the server names its first event. */
export function firstOccurrenceDate(event: StoredTimes): string {
  return zonedDayKey(event.startTime, eventZone(event));
}

/** One day of a series, at the hour and with the length of the first one. */
export function occurrenceSpan(event: StoredTimes, occurrenceDate: string | undefined): EventSpan {
  const first = spanOf(event);
  if (!occurrenceDate || occurrenceDate === firstOccurrenceDate(event)) return first;
  const zone = eventZone(event);
  return startAt(first, instantFromZonedWall(occurrenceDate, timeInput(first.start, zone), zone));
}

/** Moves a span to another start. Its length stays, also over a change of the clocks. */
export function startAt({ start, end }: EventSpan, next: Date): EventSpan {
  return { start: next, end: new Date(next.getTime() + end.getTime() - start.getTime()) };
}

export function endAfter(start: Date, minutes: number): Date {
  return new Date(start.getTime() + minutes * MINUTE_MS);
}

/** The end at a clock time of a day. One that is not after the start is on the next day. */
export function endAt(start: Date, dayKey: string, time: string): Date {
  const end = instantFromZonedWall(dayKey, time);
  return end > start ? end : instantFromZonedWall(addDaysToKey(zonedDayKey(start), 1), time);
}

export function minutesBetween({ start, end }: EventSpan): number {
  return Math.round((end.getTime() - start.getTime()) / MINUTE_MS);
}

/** "45m", "1h 30m", "2d 8h". */
export function durationLabel(minutes: number): string {
  const whole = Math.max(0, minutes);
  const parts = [
    [Math.floor(whole / 1440), "d"],
    [Math.floor(whole / 60) % 24, "h"],
    [whole % 60, "m"],
  ] as const;
  return (
    parts
      .filter(([count]) => count > 0)
      .map(([count, unit]) => `${count}${unit}`)
      .join(" ") || "0m"
  );
}

export function daysBetween(fromKey: string, toKey: string): number {
  return Math.round((Date.parse(toKey) - Date.parse(fromKey)) / DAY_MS);
}

/** The same clock time some days later. */
export function shiftDays(instant: Date, days: number, timeZone: string): Date {
  if (days === 0) return instant;
  const dayKey = addDaysToKey(zonedDayKey(instant, timeZone), days);
  return instantFromZonedWall(dayKey, timeInput(instant, timeZone), timeZone);
}

export function allDaySpan({ startKey, endKey }: EventDays, timeZone?: string): EventSpan {
  return {
    start: instantFromZonedWall(startKey, "00:00", timeZone),
    end: instantFromZonedWall(endKey, "23:59", timeZone),
  };
}
