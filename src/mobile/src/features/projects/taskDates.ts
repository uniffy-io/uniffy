import { formatMonthDay, parseCalendarDate, startOfToday } from "@shared/lib/dateFormatting";

// Further away than this a month alone could mean two different years.
const YEAR_AFTER_DAYS = 300;
const DAY_MS = 86_400_000;

/** "Jan 18", with the year once the date is far enough away to be mistaken for another one. */
export function formatTaskDate(value: string): string {
  const date = parseCalendarDate(value);
  if (Number.isNaN(date.getTime())) return "";
  const distance = Math.abs(date.getTime() - startOfToday().getTime()) / DAY_MS;
  if (distance < YEAR_AFTER_DAYS) return formatMonthDay(date);
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

/** "Dec 31 to Jan 13", or the one end that is set. */
export function formatDateSpan(
  start: string | null | undefined,
  end: string | null | undefined,
): string | null {
  if (start && end) return `${formatTaskDate(start)} to ${formatTaskDate(end)}`;
  if (start) return `From ${formatTaskDate(start)}`;
  if (end) return `Until ${formatTaskDate(end)}`;
  return null;
}
