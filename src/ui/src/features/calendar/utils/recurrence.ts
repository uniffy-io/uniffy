import type {
  CalendarEvent,
  DayOfWeek,
  RecurrenceConfig,
  RecurrencePattern,
} from "@/features/calendar/types";
import {
  addDaysToKey,
  daysBetween,
  instantAtClock,
  instantDayKey,
  shiftDays,
} from "@/features/calendar/utils/dateUtils";

const WEEK: DayOfWeek[] = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
];

export const DEFAULT_TIMES = 10;
export const MAX_TIMES = 999;

/** How far a series is followed. Nobody waits for an end that is further away. */
const HORIZON_DAYS = 36_525;

export type RecurrenceEnd = "never" | "after" | "on_date";

/** Where a series stands on the calendar. */
export interface SeriesDays {
  /** The first day of the series. */
  firstKey: string;
  /** The day of the series someone looks at. */
  openKey: string;
  /** The clock of the event, which the server repeats it by. */
  zone: string;
}

/** Series masters and their expanded occurrences; a materialized override carries `recurrenceId` instead. */
export function isRecurringEvent(
  event: Pick<CalendarEvent, "isRecurring" | "recurrence">,
): boolean {
  return Boolean(event.isRecurring || (event.recurrence && event.recurrence.pattern !== "none"));
}

function weekdayIndex(dayKey: string): number {
  return ((daysBetween("2024-01-01", dayKey) % 7) + 7) % 7;
}

function weekdayOf(dayKey: string): DayOfWeek {
  return WEEK[weekdayIndex(dayKey)];
}

export function dayOfMonth(dayKey: string): number {
  return Number(dayKey.slice(8, 10));
}

function monthOf(dayKey: string): number {
  return Number(dayKey.slice(0, 4)) * 12 + Number(dayKey.slice(5, 7)) - 1;
}

/** A rule for day 31 takes place on the last day of a shorter month. */
function dayInMonth(month: number, day: number): string {
  const year = Math.floor(month / 12);
  const last = new Date(Date.UTC(year, (month % 12) + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month % 12, Math.min(day, last))).toISOString().slice(0, 10);
}

export function isWeekly(pattern: RecurrencePattern): boolean {
  return pattern === "weekly" || pattern === "biweekly";
}

/** The rule after someone picked another pattern. Until they pick days it is the one of the event. */
export function ruleWithPattern(
  rule: RecurrenceConfig | undefined,
  pattern: RecurrencePattern,
  startKey: string,
): RecurrenceConfig {
  const weekdays = rule && isWeekly(rule.pattern) ? (rule.daysOfWeek ?? []) : [];
  const weekly = weekdays.length > 0 ? weekdays : [weekdayOf(startKey)];
  return {
    pattern,
    // The server doubles the interval of this pattern.
    interval: pattern === "biweekly" ? 1 : (rule?.interval ?? 1),
    daysOfWeek: pattern === "daily" ? [...WEEK] : isWeekly(pattern) ? weekly : undefined,
    dayOfMonth: pattern === "monthly" ? (rule?.dayOfMonth ?? dayOfMonth(startKey)) : undefined,
  };
}

function repeatsByDate({ pattern }: RecurrenceConfig): boolean {
  return pattern === "monthly" || pattern === "yearly";
}

/** The day of the month a monthly or yearly rule is counted on. */
function dateOf(rule: RecurrenceConfig, firstKey: string): number {
  return (rule.pattern === "monthly" && rule.dayOfMonth) || dayOfMonth(firstKey);
}

/** Months differ in length, so a day counted by the date moves to that date, not by days. */
function dateMovedTo(dayKey: string, fromKey: string, toKey: string): string {
  return dayInMonth(monthOf(dayKey) + monthOf(toKey) - monthOf(fromKey), dayOfMonth(toKey));
}

/** The end moves like the last event before it, which would fall out of the series otherwise. */
function endMovedTo(
  rule: RecurrenceConfig,
  fromKey: string,
  toKey: string,
  zone: string,
): string | undefined {
  if (!rule.endDate) return undefined;
  const end = new Date(rule.endDate);
  const endKey = instantDayKey(end, zone);
  const onDate = (month: number) => dayInMonth(month, dateOf(rule, fromKey));
  let days = daysBetween(fromKey, toKey);
  if (repeatsByDate(rule) && onDate(monthOf(fromKey)) === fromKey) {
    const month = monthOf(endKey);
    const last = onDate(month) > endKey ? onDate(month - 1) : onDate(month);
    days = daysBetween(endKey, dateMovedTo(last, fromKey, toKey));
  }
  return shiftDays(end, days, zone).toISOString();
}

/** The rule once its events are on other days, or undefined when it can stay as it is. */
export function ruleMovedTo(
  rule: RecurrenceConfig | undefined,
  fromKey: string,
  toKey: string,
  zone: string,
): RecurrenceConfig | undefined {
  const days = daysBetween(fromKey, toKey);
  if (!rule || rule.pattern === "none" || days === 0) return undefined;
  const turned = ((days % 7) + 7) % 7;
  const weekdays = rule.daysOfWeek ?? [];
  const followsWeekday = weekdays.includes(weekdayOf(fromKey));
  const followsDate =
    rule.pattern === "monthly" && dayInMonth(monthOf(fromKey), dateOf(rule, fromKey)) === fromKey;
  return {
    ...rule,
    daysOfWeek: followsWeekday
      ? weekdays.map((day) => WEEK[(WEEK.indexOf(day) + turned) % 7])
      : rule.daysOfWeek,
    dayOfMonth: followsDate ? dayOfMonth(toKey) : rule.dayOfMonth,
    endDate: endMovedTo(rule, fromKey, toKey, zone),
  };
}

/** The first day of a series once one of its days is on another date. */
export function firstDayMovedTo(
  rule: RecurrenceConfig | undefined,
  firstKey: string,
  fromKey: string,
  toKey: string,
): string {
  const onDate = (dayKey: string) =>
    !!rule && dayInMonth(monthOf(dayKey), dateOf(rule, firstKey)) === dayKey;
  return fromKey !== toKey && rule && repeatsByDate(rule) && onDate(firstKey) && onDate(fromKey)
    ? dateMovedTo(firstKey, fromKey, toKey)
    : addDaysToKey(firstKey, daysBetween(fromKey, toKey));
}

/** The days a rule names once this many of its days, weeks, months or years have passed. */
function daysAfter(rule: RecurrenceConfig, firstKey: string, passed: number): string[] {
  const weekdays = rule.daysOfWeek ?? [];
  if (rule.pattern === "daily") {
    const day = addDaysToKey(firstKey, passed);
    return weekdays.length === 0 || weekdays.includes(weekdayOf(day)) ? [day] : [];
  }
  if (isWeekly(rule.pattern)) {
    const named = weekdays.length > 0 ? weekdays : [weekdayOf(firstKey)];
    const monday = addDaysToKey(firstKey, passed * 7 - weekdayIndex(firstKey));
    return WEEK.flatMap((day, index) => (named.includes(day) ? [addDaysToKey(monday, index)] : []));
  }
  const months = rule.pattern === "yearly" ? passed * 12 : passed;
  return [dayInMonth(monthOf(firstKey) + months, dateOf(rule, firstKey))];
}

/** The days a rule names, in order and whatever its end. The first event can be on another day. */
function* daysNamed(rule: RecurrenceConfig, firstKey: string): Generator<string> {
  if (rule.pattern === "none") return;
  const interval = Math.max(1, rule.interval) * (rule.pattern === "biweekly" ? 2 : 1);
  const horizonKey = addDaysToKey(firstKey, HORIZON_DAYS);
  for (let passed = 0; passed <= HORIZON_DAYS; passed += interval) {
    for (const day of daysAfter(rule, firstKey, passed)) {
      if (day > horizonKey) return;
      if (day >= firstKey) yield day;
    }
  }
}

function timesBefore(rule: RecurrenceConfig, firstKey: string, dayKey: string): number {
  let times = 0;
  for (const day of daysNamed(rule, firstKey)) {
    if (day >= dayKey) break;
    times++;
  }
  return times;
}

function dayOfTime(rule: RecurrenceConfig, firstKey: string, time: number): string | undefined {
  let times = 0;
  for (const day of daysNamed(rule, firstKey)) {
    times++;
    if (times === time) return day;
  }
  return undefined;
}

/** No event of a series comes after this day. The last one can be before it. */
function endOf(rule: RecurrenceConfig, firstKey: string, zone: string): string | undefined {
  if (rule.pattern === "none") return firstKey;
  const byDate = rule.endDate ? instantDayKey(rule.endDate, zone) : undefined;
  const byTimes = rule.maxOccurrences ? dayOfTime(rule, firstKey, rule.maxOccurrences) : undefined;
  return byDate && byTimes && byTimes < byDate ? byTimes : (byDate ?? byTimes);
}

function lastDayOf(rule: RecurrenceConfig, firstKey: string, zone: string): string | undefined {
  const end = endOf(rule, firstKey, zone);
  if (!end) return undefined;
  let last = firstKey;
  for (const day of daysNamed(rule, firstKey)) {
    if (day > end) break;
    last = day;
  }
  return last;
}

/** The later of today and the open day. Somebody can have seen every day up to it. */
function seenUntil({ openKey, zone }: SeriesDays): string {
  const today = instantDayKey(new Date(), zone);
  return openKey > today ? openKey : today;
}

/**
 * The last day that stays when a new rule ends a series before days somebody could miss. A first
 * end that is still ahead is no such case, nor are days that go because their weekday was taken out.
 */
export function lastDayLeft(
  rule: RecurrenceConfig | undefined,
  next: RecurrenceConfig,
  days: SeriesDays,
): string | undefined {
  const { firstKey, zone } = days;
  const end = endOf(next, firstKey, zone);
  if (!rule || rule.pattern === "none" || !end) return undefined;
  const last = lastDayOf(rule, firstKey, zone);
  const endsTooEarly = last ? last > end : next.pattern === "none" || end < seenUntil(days);
  return endsTooEarly ? lastDayOf(next, firstKey, zone) : undefined;
}

/** The end of that day, so the event on it still takes place. */
export function endDateOn(dayKey: string, zone: string): string {
  return instantAtClock(dayKey, "23:59", zone).toISOString();
}

/** Another kind of end. The series keeps its days until someone picks a number or a date. */
export function ruleWithEnd(
  rule: RecurrenceConfig,
  end: RecurrenceEnd,
  days: SeriesDays,
): RecurrenceConfig {
  const { firstKey, zone } = days;
  const endless = { ...rule, endDate: undefined, maxOccurrences: undefined };
  const last = lastDayOf(rule, firstKey, zone);
  if (end === "on_date" && last) return { ...endless, endDate: endDateOn(last, zone) };
  if (end !== "after") return endless;
  const times = timesBefore(endless, firstKey, addDaysToKey(last ?? seenUntil(days), 1));
  const atLeast = last ? 1 : DEFAULT_TIMES;
  return { ...endless, maxOccurrences: Math.min(MAX_TIMES, Math.max(atLeast, times)) };
}

/** A series that begins on this day takes only what is left of a limited number of times. */
export function ruleFrom(
  rule: RecurrenceConfig | undefined,
  firstKey: string,
  occurrenceDate: string,
): RecurrenceConfig | undefined {
  if (!rule?.maxOccurrences) return rule;
  const left = rule.maxOccurrences - timesBefore(rule, firstKey, occurrenceDate);
  return { ...rule, maxOccurrences: Math.max(1, left) };
}

/** Whether a series has an event on this day. The first one is always there. */
export function ruleHolds(
  rule: RecurrenceConfig | undefined,
  firstKey: string,
  dayKey: string,
  zone: string,
): boolean {
  if (dayKey === firstKey) return true;
  if (!rule) return false;
  const end = endOf(rule, firstKey, zone);
  if (end && dayKey > end) return false;
  for (const day of daysNamed(rule, firstKey)) {
    if (day >= dayKey) return day === dayKey;
  }
  return false;
}
