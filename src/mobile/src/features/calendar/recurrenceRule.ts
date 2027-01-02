import { RecurrenceEditScope } from "@uniffy/proto/cal/v1/calendar_pb";
import {
  OCCURRENCE_SEPARATOR,
  type SerializedEvent,
  type SerializedRecurrence,
} from "@features/calendar/calendarSerializer";
import {
  daysBetween,
  eventZone,
  firstOccurrenceDate,
  shiftDays,
} from "@features/calendar/eventTimes";
import { addDaysToKey } from "@shared/lib/days";
import { instantFromZonedWall, zonedDayKey } from "@shared/lib/zonedTime";

const WEEK = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

/** How far a series is followed. Nobody waits for an end that is further away. */
const HORIZON_DAYS = 36_525;

/** Two rules that agree on as many days agree on all of them. */
const DAYS_COMPARED = 14;

function weekdayIndex(dayKey: string): number {
  return (new Date(`${dayKey}T00:00:00Z`).getUTCDay() + 6) % 7;
}

/** "monday", the way a rule names a day. */
export function weekdayOf(dayKey: string): string {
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

const isWeekly = (pattern: string) => pattern === "WEEKLY" || pattern === "BIWEEKLY";

/** The rule after someone picked another pattern. Until they pick days it is the one of the event. */
export function ruleWithPattern(
  rule: SerializedRecurrence | undefined,
  pattern: string,
  startKey: string,
): SerializedRecurrence {
  const chosen = rule && isWeekly(rule.pattern) ? rule.daysOfWeek : [];
  const weekly = chosen.length > 0 ? chosen : [weekdayOf(startKey)];
  return {
    pattern,
    // The server doubles the interval of this pattern.
    interval: pattern === "BIWEEKLY" ? 1 : (rule?.interval ?? 1),
    daysOfWeek: pattern === "DAILY" ? WEEK : isWeekly(pattern) ? weekly : [],
    dayOfMonth: pattern === "MONTHLY" ? (rule?.dayOfMonth ?? dayOfMonth(startKey)) : undefined,
  };
}

function repeatsByDate({ pattern }: SerializedRecurrence): boolean {
  return pattern === "MONTHLY" || pattern === "YEARLY";
}

/** The day of the month a monthly or yearly rule is counted on. */
function dateOf(rule: SerializedRecurrence, firstKey: string): number {
  return (rule.pattern === "MONTHLY" && rule.dayOfMonth) || dayOfMonth(firstKey);
}

/** Months differ in length, so a day counted by the date moves to that date, not by days. */
function dateMovedTo(dayKey: string, fromKey: string, toKey: string): string {
  return dayInMonth(monthOf(dayKey) + monthOf(toKey) - monthOf(fromKey), dayOfMonth(toKey));
}

/** The first day of a series once one of its days is on another date. */
export function firstDayMovedTo(
  rule: SerializedRecurrence | undefined,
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

/** The end moves like the last event before it, which would fall out of the series otherwise. */
function endMovedTo(
  rule: SerializedRecurrence,
  fromKey: string,
  toKey: string,
  zone: string,
): string | undefined {
  if (!rule.endDate) return undefined;
  const end = new Date(rule.endDate);
  const endKey = zonedDayKey(end, zone);
  const day = dateOf(rule, fromKey);
  const onDate = (month: number) => dayInMonth(month, day);
  let days = daysBetween(fromKey, toKey);
  if (repeatsByDate(rule) && onDate(monthOf(fromKey)) === fromKey) {
    const month = monthOf(endKey);
    const last = onDate(month) > endKey ? onDate(month - 1) : onDate(month);
    days = daysBetween(endKey, dateMovedTo(last, fromKey, toKey));
  }
  return shiftDays(end, days, zone).toISOString();
}

/**
 * The rule of a series once one of its dates is on another day. The server repeats by the days in
 * the rule and not by the date, so the days have to follow. Days that are not the one of the date
 * were chosen on purpose and stay.
 */
export function ruleMovedTo<Rule extends SerializedRecurrence | undefined>(
  rule: Rule,
  fromKey: string,
  toKey: string,
  zone: string,
): Rule {
  const days = daysBetween(fromKey, toKey);
  if (!rule || days === 0) return rule;
  const { daysOfWeek } = rule;
  const turned = ((days % 7) + 7) % 7;
  const followsWeekday = daysOfWeek.length < 7 && daysOfWeek.includes(weekdayOf(fromKey));
  const followsDate =
    rule.pattern === "MONTHLY" && dayInMonth(monthOf(fromKey), dateOf(rule, fromKey)) === fromKey;
  return {
    ...rule,
    daysOfWeek: followsWeekday
      ? WEEK.filter((_, index) => daysOfWeek.includes(WEEK[(index - turned + 7) % 7]))
      : daysOfWeek,
    dayOfMonth: followsDate ? dayOfMonth(toKey) : rule.dayOfMonth,
    endDate: endMovedTo(rule, fromKey, toKey, zone),
  };
}

/** The days a rule names once this many of its days, weeks, months or years have passed. */
function daysAfter(rule: SerializedRecurrence, firstKey: string, passed: number): string[] {
  const { pattern, daysOfWeek } = rule;
  if (pattern === "DAILY") {
    const day = addDaysToKey(firstKey, passed);
    return daysOfWeek.length === 0 || daysOfWeek.includes(weekdayOf(day)) ? [day] : [];
  }
  if (isWeekly(pattern)) {
    const named = daysOfWeek.length > 0 ? daysOfWeek : [weekdayOf(firstKey)];
    const monday = addDaysToKey(firstKey, passed * 7 - weekdayIndex(firstKey));
    return WEEK.flatMap((day, index) => (named.includes(day) ? [addDaysToKey(monday, index)] : []));
  }
  const months = pattern === "YEARLY" ? passed * 12 : passed;
  return [dayInMonth(monthOf(firstKey) + months, dateOf(rule, firstKey))];
}

/** The days a rule names, in order and whatever its end. The first event can be on another day. */
function* daysNamed(rule: SerializedRecurrence, firstKey: string): Generator<string> {
  if (rule.pattern === "NONE") return;
  const interval = Math.max(1, rule.interval) * (rule.pattern === "BIWEEKLY" ? 2 : 1);
  const horizonKey = addDaysToKey(firstKey, HORIZON_DAYS);
  for (let passed = 0; passed <= HORIZON_DAYS; passed += interval) {
    for (const day of daysAfter(rule, firstKey, passed)) {
      if (day > horizonKey) return;
      if (day >= firstKey) yield day;
    }
  }
}

function timesBefore(rule: SerializedRecurrence, firstKey: string, dayKey: string): number {
  let times = 0;
  for (const day of daysNamed(rule, firstKey)) {
    if (day >= dayKey) break;
    times++;
  }
  return times;
}

function dayOfTime(rule: SerializedRecurrence, firstKey: string, time: number): string | undefined {
  let times = 0;
  for (const day of daysNamed(rule, firstKey)) {
    times++;
    if (times === time) return day;
  }
  return undefined;
}

/** No event of a series comes after this day. The last one can be before it. */
function endOf(
  rule: SerializedRecurrence | undefined,
  firstKey: string,
  zone: string,
): string | undefined {
  if (!rule) return firstKey;
  const byDate = rule.endDate ? zonedDayKey(rule.endDate, zone) : undefined;
  const byTimes = rule.maxOccurrences ? dayOfTime(rule, firstKey, rule.maxOccurrences) : undefined;
  return byDate && byTimes && byTimes < byDate ? byTimes : (byDate ?? byTimes);
}

function lastDayOf(
  rule: SerializedRecurrence | undefined,
  firstKey: string,
  zone: string,
): string | undefined {
  const end = endOf(rule, firstKey, zone);
  if (!rule || !end) return end;
  let last = firstKey;
  for (const day of daysNamed(rule, firstKey)) {
    if (day > end) break;
    last = day;
  }
  return last;
}

/** Where a series stands on the calendar. */
export type SeriesDays = {
  /** The first day of the series. */
  firstKey: string;
  /** The day of the series someone looks at. */
  openKey: string;
  /** The clock of the event, which the server repeats it by. */
  zone: string;
};

/** The later of today and the open day. Somebody can have seen every day up to it. */
function seenUntil({ openKey, zone }: SeriesDays): string {
  const today = zonedDayKey(new Date(), zone);
  return openKey > today ? openKey : today;
}

/**
 * The last day that stays when a new rule ends a series before days somebody could miss. A first
 * end that is still ahead is no such case, nor are days that go because their weekday was taken out.
 */
export function lastDayLeft(
  rule: SerializedRecurrence,
  next: SerializedRecurrence | undefined,
  days: SeriesDays,
): string | undefined {
  const { firstKey, zone } = days;
  const end = endOf(next, firstKey, zone);
  if (!end) return undefined;
  const last = lastDayOf(rule, firstKey, zone);
  const endsTooEarly = last ? last > end : !next || end < seenUntil(days);
  return endsTooEarly ? lastDayOf(next, firstKey, zone) : undefined;
}

/** The end of that day, so the event on it still takes place. */
export function endDateOn(dayKey: string, zone: string): string {
  return instantFromZonedWall(dayKey, "23:59", zone).toISOString();
}

/**
 * A rule that begins on a later day of a series, as one of the whole series that names the same
 * days from there on. Undefined when there is none, such as every second week from an odd one.
 */
export function ruleFromStart(
  rule: SerializedRecurrence,
  firstKey: string,
  fromKey: string,
): SerializedRecurrence | undefined {
  const theirs = daysNamed(rule, fromKey);
  let compared = 0;
  for (const day of daysNamed(rule, firstKey)) {
    if (day < fromKey) continue;
    if (day !== theirs.next().value) return undefined;
    if (++compared === DAYS_COMPARED) break;
  }
  const { maxOccurrences } = rule;
  return {
    ...rule,
    maxOccurrences: maxOccurrences && maxOccurrences + timesBefore(rule, firstKey, fromKey),
  };
}

type Series = Pick<
  SerializedEvent,
  "startTime" | "endTime" | "isAllDay" | "timezone" | "recurrence"
>;

/**
 * The rule as the form shows it for one date. A change of this and the following dates begins a
 * series of its own, which takes only what is left of a limited number of times.
 */
export function ruleInScope(
  event: Series,
  scope: RecurrenceEditScope | undefined,
  occurrenceDate: string | undefined,
): SerializedRecurrence | undefined {
  const rule = event.recurrence;
  if (!rule?.maxOccurrences || scope !== RecurrenceEditScope.THIS_AND_FOLLOWING || !occurrenceDate)
    return rule;
  const spent = timesBefore(rule, firstOccurrenceDate(event), occurrenceDate);
  return { ...rule, maxOccurrences: Math.max(1, rule.maxOccurrences - spent) };
}

/** `ruleMovedTo` for two moments, whose days are those on the clock of the event. */
export function ruleMovedWith<Rule extends SerializedRecurrence | undefined>(
  rule: Rule,
  event: Pick<SerializedEvent, "timezone">,
  from: Date,
  to: Date,
): Rule {
  const zone = eventZone(event);
  return ruleMovedTo(rule, zonedDayKey(from, zone), zonedDayKey(to, zone), zone);
}

export function sameRule(
  a: SerializedRecurrence | undefined,
  b: SerializedRecurrence | undefined,
): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * What the opened day of a series is called after a save. Its name holds the series and the date, a
 * change of the following days begins a series of its own, and another rule can leave the day out.
 */
export function dayIdAfterSave({
  eventId,
  savedId,
  scope,
  dayKey,
  ruleChosen,
}: {
  eventId: string;
  savedId: string;
  scope: RecurrenceEditScope;
  dayKey: string;
  ruleChosen: boolean;
}): string | null {
  if (scope === RecurrenceEditScope.THIS_AND_FOLLOWING) return savedId;
  if (scope !== RecurrenceEditScope.ALL_EVENTS) return null;
  return ruleChosen ? eventId : `${eventId}${OCCURRENCE_SEPARATOR}${dayKey}`;
}
