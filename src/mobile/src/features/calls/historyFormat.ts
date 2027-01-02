import { getEffectiveTimeZone } from "@core/datetimePrefs";

/** When a call started, in the member's display time zone and to the minute. */
export function formatCallStart(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: getEffectiveTimeZone(),
  });
}

export function formatCallClock(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
    timeZone: getEffectiveTimeZone(),
  });
}

/** "Today", "Yesterday" or a short date, for lists. */
export function formatCallDay(iso: string, now: Date = new Date()): string {
  const timeZone = getEffectiveTimeZone();
  const dayOf = (date: Date) => date.toLocaleDateString("en-CA", { timeZone });
  const date = new Date(iso);
  const day = dayOf(date);
  if (day === dayOf(now)) return "Today";
  if (day === dayOf(new Date(now.getTime() - 24 * 60 * 60 * 1000))) return "Yesterday";
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(day.slice(0, 4) === dayOf(now).slice(0, 4) ? {} : { year: "numeric" }),
    timeZone,
  });
}
