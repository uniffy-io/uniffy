import type { WeekStartDay } from "@core/datetimePrefs";
import { daysInMonth, startOfMonth, startOfWeek } from "@shared/lib/days";
import { pad2 } from "@shared/lib/zonedTime";

export type CalendarView = "day" | "week" | "month" | "agenda";
export type RailUnit = "day" | "week" | "month";

export interface RailItem {
  key: string;
  /** Day, week start, or month start - the period the pill stands for. */
  date: Date;
  /** Small line of the pill: the weekday, the month of a week, the year of a month. */
  caption: string;
  primary: string;
  /** Name of the month, before its first day. */
  marker?: string;
  markerWidth: number;
  isToday: boolean;
  /** Marker, pill and gap, so the list can lay itself out. */
  width: number;
  offset: number;
}

const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const MONTH_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

const MONTH_LONG = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

// Half-window per unit: two years of months, half a year of weeks, six weeks of
// days. The rail rebuilds around a new anchor before the reader reaches an end.
const SPAN: Record<RailUnit, number> = { day: 45, week: 26, month: 24 };

// The window is anchored to a stride rather than to the selection, so stepping
// one period keeps the same pills on screen; only crossing a stride boundary
// rebuilds, and the runway left on either side is always SPAN minus STRIDE.
const STRIDE: Record<RailUnit, number> = { day: 15, week: 8, month: 8 };

const PILL_WIDTH: Record<RailUnit, number> = { day: 44, week: 64, month: 52 };
export const RAIL_GAP = 4;

/**
 * Width of one place on the rail, a pill and its gap. Whole places fill the rail, because a cut
 * "4 to 10" reads as another date. Computed and not measured: exact offsets let the rail center a
 * period at once instead of scrolling to a guess.
 */
export function railPlace(unit: RailUnit, fontScale: number, railWidth: number): number {
  const smallest = Math.round(PILL_WIDTH[unit] * fontScale) + RAIL_GAP;
  const room = railWidth + RAIL_GAP;
  return Math.floor(room / Math.max(1, Math.floor(room / smallest)));
}

/** The item to start the rail with, so the chosen one stands in the middle. */
export function railStartIndex(
  items: readonly RailItem[],
  activeIndex: number,
  railWidth: number,
): number {
  const active = items[activeIndex];
  if (!active) return 0;
  const pillCenter = active.offset + (active.width + active.markerWidth) / 2;
  const ideal = pillCenter - railWidth / 2;
  return items.reduce(
    (best, item, index) =>
      Math.abs(item.offset - ideal) < Math.abs(items[best].offset - ideal) ? index : best,
    0,
  );
}

export function railUnitFor(viewMode: CalendarView): RailUnit {
  if (viewMode === "day") return "day";
  if (viewMode === "week") return "week";
  return "month";
}

function startOfDayToken(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function periodStart(unit: RailUnit, date: Date, weekStartsOn: WeekStartDay): Date {
  if (unit === "day") return startOfDayToken(date);
  if (unit === "week") return startOfWeek(date, weekStartsOn);
  return startOfMonth(date);
}

/** The key of the period containing a date, so the rail can find it without scanning dates. */
export function railKeyFor(unit: RailUnit, date: Date, weekStartsOn: WeekStartDay): string {
  const start = periodStart(unit, date, weekStartsOn);
  const stamp = `${start.getFullYear()}-${pad2(start.getMonth() + 1)}`;
  if (unit === "month") return stamp;
  const full = `${stamp}-${pad2(start.getDate())}`;
  return unit === "week" ? `W${full}` : full;
}

function shifted(unit: RailUnit, start: Date, steps: number): Date {
  if (unit === "month") return new Date(start.getFullYear(), start.getMonth() + steps, 1);
  const d = new Date(start);
  d.setDate(d.getDate() + steps * (unit === "week" ? 7 : 1));
  return d;
}

/** Ordinal of a period on an absolute axis, for the stride arithmetic below. */
function periodIndex(unit: RailUnit, start: Date): number {
  if (unit === "month") return start.getFullYear() * 12 + start.getMonth();
  const days = Math.floor(
    Date.UTC(start.getFullYear(), start.getMonth(), start.getDate()) / 86_400_000,
  );
  return unit === "week" ? Math.floor(days / 7) : days;
}

/**
 * Key of the window holding a date. It only changes when the selection leaves
 * its stride, which is what keeps the rail from rebuilding on every step - and
 * being a key rather than a Date, it is a complete memo dependency.
 */
export function railAnchorKey(unit: RailUnit, date: Date, weekStartsOn: WeekStartDay): string {
  const start = periodStart(unit, date, weekStartsOn);
  const stride = STRIDE[unit];
  const into = ((periodIndex(unit, start) % stride) + stride) % stride;
  return railKeyFor(unit, shifted(unit, start, -into), weekStartsOn);
}

function dateFromRailKey(key: string): Date {
  const [year, month, day] = key.replace("W", "").split("-").map(Number);
  return new Date(year, month - 1, day ?? 1);
}

function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export function buildRailItems({
  unit,
  anchorKey,
  today,
  weekStartsOn,
  place,
}: {
  unit: RailUnit;
  anchorKey: string;
  today: Date;
  weekStartsOn: WeekStartDay;
  place: number;
}): RailItem[] {
  const center = periodStart(unit, dateFromRailKey(anchorKey), weekStartsOn);
  const span = SPAN[unit];
  const items: RailItem[] = [];
  let offset = 0;
  let previousMonth = -1;

  for (let step = -span; step <= span; step++) {
    const date = shifted(unit, center, step);
    const month = MONTH_SHORT[date.getMonth()];
    let caption: string;
    let primary: string;
    let isToday: boolean;
    if (unit === "day") {
      caption = DAY_SHORT[date.getDay()];
      primary = String(date.getDate());
      isToday = sameDay(date, today);
    } else if (unit === "week") {
      const end = new Date(date);
      end.setDate(end.getDate() + 6);
      caption = month;
      primary = `${date.getDate()} to ${end.getDate()}`;
      isToday = today >= date && today <= end;
    } else {
      caption = String(date.getFullYear());
      primary = month;
      isToday = date.getFullYear() === today.getFullYear() && date.getMonth() === today.getMonth();
    }
    // The other pills name their month themselves.
    const marker = unit === "day" && date.getMonth() !== previousMonth ? month : undefined;
    const markerWidth = marker ? place : 0;
    previousMonth = date.getMonth();
    const width = place + markerWidth;

    items.push({
      key: railKeyFor(unit, date, weekStartsOn),
      date,
      caption,
      primary,
      marker,
      markerWidth,
      isToday,
      width,
      offset,
    });
    offset += width;
  }

  return items;
}

/** Title of the calendar: the month in view. */
export function monthTitle(date: Date): string {
  return `${MONTH_LONG[date.getMonth()]} ${date.getFullYear()}`;
}

/** The full period name a screen reader announces for a pill. */
export function railAccessibilityLabel(unit: RailUnit, item: RailItem): string {
  const date = item.date;
  if (unit === "day") {
    return `${DAY_SHORT[date.getDay()]} ${date.getDate()} ${MONTH_LONG[date.getMonth()]} ${date.getFullYear()}`;
  }
  if (unit === "week") {
    return `Week of ${date.getDate()} ${MONTH_LONG[date.getMonth()]} ${date.getFullYear()}`;
  }
  return monthTitle(date);
}

/**
 * A tap keeps the reader's place inside the period: the same weekday in another
 * week, the same date in another month. The agenda is the exception - it lists
 * forward from one day, so a month means that month from its start.
 */
export function resolveRailSelection({
  unit,
  viewMode,
  item,
  current,
  today,
  weekStartsOn,
}: {
  unit: RailUnit;
  viewMode: CalendarView;
  item: RailItem;
  current: Date;
  today: Date;
  weekStartsOn: WeekStartDay;
}): Date {
  if (unit === "day") return new Date(item.date);

  if (unit === "week") {
    const weekday = (current.getDay() - weekStartsOn + 7) % 7;
    const next = new Date(item.date);
    next.setDate(next.getDate() + weekday);
    return next;
  }

  const year = item.date.getFullYear();
  const month = item.date.getMonth();
  if (viewMode === "agenda") {
    const isCurrentMonth = year === today.getFullYear() && month === today.getMonth();
    return isCurrentMonth ? new Date(today) : new Date(year, month, 1);
  }
  return new Date(year, month, Math.min(current.getDate(), daysInMonth(new Date(year, month, 1))));
}
