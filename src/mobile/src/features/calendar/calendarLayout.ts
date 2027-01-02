import type { WeekStartDay } from "@core/datetimePrefs";
import { addDays, startOfMonth, startOfWeek } from "@shared/lib/days";
import { localDayKey, pad2, zonedDayKey, zonedMinutesSinceMidnight } from "@shared/lib/zonedTime";
import type { SerializedEvent } from "@features/calendar/calendarSerializer";
import { eventDays } from "@features/calendar/eventTimes";

export const DAY_MINUTES = 24 * 60;
export const HOUR_HEIGHT = 60;
export const GRID_HEIGHT = 24 * HOUR_HEIGHT;
/** Width of the column with the hours, the same in the day and the week. */
export const HOUR_COLUMN = 52;

const SHORTEST_EVENT_MIN = 30;
// A broken end date must not walk through years of days.
const MAX_EVENT_DAYS = 62;
const MORNING_HOUR = 8;

export function minutesToOffset(minutes: number): number {
  return (minutes / 60) * HOUR_HEIGHT;
}

/** "14:30", the form a route param carries. */
export function minutesToHHMM(minutes: number): string {
  return `${pad2(Math.floor(minutes / 60))}:${pad2(minutes % 60)}`;
}

/** "2:30 PM", the form a reader sees. */
export function clockLabel(minutes: number): string {
  const hour = Math.floor(minutes / 60) % 24;
  return `${hour % 12 === 0 ? 12 : hour % 12}:${pad2(minutes % 60)} ${hour < 12 ? "AM" : "PM"}`;
}

export function hourLabel(hour: number): string {
  return clockLabel(hour * 60).replace(":00", "");
}

/** Whether an event touches a day. One that spans several days belongs to each of them. */
export function eventCoversDay(event: SerializedEvent, dayKey: string): boolean {
  if (!event.startTime) return false;
  const { startKey, endKey } = eventDays(event);
  return startKey <= dayKey && dayKey <= endKey;
}

function byStartTime(a: SerializedEvent, b: SerializedEvent): number {
  return new Date(a.startTime).getTime() - new Date(b.startTime).getTime();
}

/** Events under every day they touch, as "YYYY-MM-DD". */
export function groupEventsByDay(
  events: readonly SerializedEvent[],
): Map<string, SerializedEvent[]> {
  const byDay = new Map<string, SerializedEvent[]>();
  for (const event of events) {
    if (!event.startTime) continue;
    const { startKey, endKey } = eventDays(event);
    const [year, month, day] = startKey.split("-").map(Number);
    let cursor = new Date(year, month - 1, day);
    for (let walked = 0; walked < MAX_EVENT_DAYS; walked++) {
      const key = localDayKey(cursor);
      if (key > endKey) break;
      byDay.set(key, [...(byDay.get(key) ?? []), event]);
      cursor = addDays(cursor, 1);
    }
  }
  for (const [key, dayEvents] of byDay) byDay.set(key, dayEvents.sort(byStartTime));
  return byDay;
}

/** Clock position of an event. One that ends at or after midnight fills its day to the end. */
export function eventMinutes(event: Pick<SerializedEvent, "startTime" | "endTime">): {
  startMin: number;
  endMin: number;
} {
  const startMin = zonedMinutesSinceMidnight(event.startTime);
  const endMin = event.endTime
    ? zonedMinutesSinceMidnight(event.endTime)
    : startMin + SHORTEST_EVENT_MIN;
  return { startMin, endMin: endMin <= startMin ? DAY_MINUTES : endMin };
}

type TimeSpan = { id: string; startMin: number; endMin: number };
type ColumnPlacement = { colIndex: number; colCount: number };

/**
 * Side by side columns for events that overlap. A run of events that touch each other is a cluster,
 * and each takes the first column that is free again. All of a cluster share one width.
 */
export function packEventColumns(spans: readonly TimeSpan[]): Map<string, ColumnPlacement> {
  const sorted = [...spans].sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);
  const placement = new Map<string, ColumnPlacement>();
  let cluster: { id: string; colIndex: number }[] = [];
  let columnEnds: number[] = [];
  let clusterEnd = -1;

  const close = () => {
    for (const { id, colIndex } of cluster) {
      placement.set(id, { colIndex, colCount: columnEnds.length });
    }
    cluster = [];
    columnEnds = [];
  };

  for (const span of sorted) {
    if (span.startMin >= clusterEnd) {
      close();
      clusterEnd = -1;
    }
    let colIndex = columnEnds.findIndex((end) => span.startMin >= end);
    if (colIndex === -1) colIndex = columnEnds.length;
    columnEnds[colIndex] = span.endMin;
    cluster.push({ id: span.id, colIndex });
    clusterEnd = Math.max(clusterEnd, span.endMin);
  }
  close();
  return placement;
}

/** Ids of the spans that overlap another one. */
export function overlappingIds(spans: readonly TimeSpan[]): Set<string> {
  const ids = new Set<string>();
  const sorted = [...spans].sort((a, b) => a.startMin - b.startMin);
  let latest: TimeSpan | undefined;
  for (const span of sorted) {
    if (latest && span.startMin < latest.endMin) {
      ids.add(latest.id);
      ids.add(span.id);
    }
    if (!latest || span.endMin > latest.endMin) latest = span;
  }
  return ids;
}

type TimedBlock = ColumnPlacement & {
  event: SerializedEvent;
  startMin: number;
  endMin: number;
  /** Double booked. Cancelled and free events take a column and never clash. */
  conflict: boolean;
  /** False on the later days of an event that spans several, where the title is not repeated. */
  startsHere: boolean;
};

/** The events with a time on one day, with their columns. */
export function layoutTimedEvents(
  events: readonly SerializedEvent[],
  dayKey: string,
  countsAsConflict: (event: SerializedEvent) => boolean,
): TimedBlock[] {
  const timed = events
    .filter((event) => !event.isAllDay && eventCoversDay(event, dayKey))
    .map((event) => ({ event, id: event.id, ...eventMinutes(event) }));
  const placement = packEventColumns(timed);
  const conflicts = overlappingIds(timed.filter(({ event }) => countsAsConflict(event)));
  return timed.map(({ event, id, startMin, endMin }) => ({
    event,
    startMin,
    endMin,
    ...(placement.get(id) ?? { colIndex: 0, colCount: 1 }),
    conflict: conflicts.has(id),
    startsHere: zonedDayKey(event.startTime) === dayKey,
  }));
}

export function dayHasConflict(
  events: readonly SerializedEvent[],
  countsAsConflict: (event: SerializedEvent) => boolean,
): boolean {
  const spans = events
    .filter((event) => !event.isAllDay && event.startTime && countsAsConflict(event))
    .map((event) => ({ id: event.id, ...eventMinutes(event) }));
  return overlappingIds(spans).size > 0;
}

type AllDayBar = { event: SerializedEvent; startCol: number; endCol: number; row: number };

/**
 * One bar per all-day event across the days it covers, stacked in rows. Cut into days, the later
 * pieces would have no title and read as empty boxes.
 */
export function layoutAllDayBars(
  events: readonly SerializedEvent[],
  dayKeys: readonly string[],
): { bars: AllDayBar[]; rowCount: number } {
  const taken: Set<number>[] = [];
  const bars: AllDayBar[] = [];
  const allDay = events
    .filter((event) => event.isAllDay && event.startTime)
    // The longer one goes first, and shorter ones fill the gaps around it.
    .sort(
      (a, b) =>
        byStartTime(a, b) ||
        new Date(b.endTime || b.startTime).getTime() - new Date(a.endTime || a.startTime).getTime(),
    );
  for (const event of allDay) {
    const { startKey, endKey } = eventDays(event);
    const startCol = dayKeys.findIndex((key) => key >= startKey);
    const endCol = dayKeys.filter((key) => key <= endKey).length - 1;
    if (startCol === -1 || endCol < startCol) continue;
    const columns = Array.from({ length: endCol - startCol + 1 }, (_, i) => startCol + i);
    let row = taken.findIndex((cells) => columns.every((column) => !cells.has(column)));
    if (row === -1) row = taken.push(new Set()) - 1;
    for (const column of columns) taken[row].add(column);
    bars.push({ event, startCol, endCol, row });
  }
  return { bars, rowCount: taken.length };
}

export type MonthCell = { date: Date; inMonth: boolean };

/** Whole weeks around a month, with the days of its neighbors at both ends. */
export function buildMonthWeeks(month: Date, weekStartsOn: WeekStartDay): MonthCell[][] {
  const first = startOfMonth(month);
  const weeks: MonthCell[][] = [];
  let cursor = startOfWeek(first, weekStartsOn);
  do {
    weeks.push(
      Array.from({ length: 7 }, (_, i) => {
        const date = addDays(cursor, i);
        return { date, inMonth: date.getMonth() === first.getMonth() };
      }),
    );
    cursor = addDays(cursor, 7);
  } while (cursor.getMonth() === first.getMonth());
  return weeks;
}

/**
 * First hour to show when a day or a week opens: a little before now, or before the first event of
 * a day that is not today.
 */
export function openingHour(blocks: readonly { startMin: number }[], nowMin?: number): number {
  const first =
    nowMin ??
    (blocks.length > 0 ? Math.min(...blocks.map((block) => block.startMin)) : MORNING_HOUR * 60);
  return Math.max(0, first / 60 - 1);
}

/**
 * The lines of a title in a narrow column. Only whole words start a line, and the last line holds
 * the rest, to be cut at the edge. Breaking words in the middle reads worse than losing some.
 */
export function narrowTitle(title: string, letters: number, maxLines: number): string[] {
  const words = title.trim().split(/\s+/);
  const lines: string[] = [];
  for (let index = 0; index < words.length; index++) {
    const line = lines.at(-1);
    if (line !== undefined && `${line} ${words[index]}`.length <= letters) {
      lines[lines.length - 1] = `${line} ${words[index]}`;
    } else if (lines.length === maxLines) {
      lines[lines.length - 1] = [line, ...words.slice(index)].join(" ");
      break;
    } else {
      lines.push(words[index]);
    }
  }
  return lines;
}
