import type { CalendarEvent, RecurrenceConfig } from "@/features/calendar/types";
import {
  clockOf,
  eventZone,
  formatDateWithDay,
  instantAtClock,
  instantDayKey,
} from "@/features/calendar/utils/dateUtils";
import { lastDayLeft } from "@/features/calendar/utils/recurrence";
import type { SeriesDays } from "@/features/calendar/utils/recurrence";

const MAX_NAMED_DAYS = 3;

/** What the server would do to a series under another rule. */
export interface RulePreview {
  /** Start of the one event that stays when the series stops repeating. */
  firstStart: string;
  /** Starts of the events edited on their own that the rule removes. */
  removedStarts: string[];
}

interface RuleQuestion {
  title: string;
  message: string;
  confirmLabel: string;
}

type Series = Pick<CalendarEvent, "startTime" | "isAllDay" | "timezone" | "recurrence">;

/** The page shows an all-day event on its own date and any other one on the clock of the reader. */
function dayOf(series: Series, start: string): string {
  return formatDateWithDay(
    series.isAllDay ? instantDayKey(start, eventZone(series)) : new Date(start),
  );
}

function namesOf(series: Series, starts: string[]): string {
  const names = starts.slice(0, MAX_NAMED_DAYS).map((start) => dayOf(series, start));
  const more = starts.length - names.length;
  return more > 0 ? `${names.join("; ")} and ${more} more` : names.join("; ");
}

function editedDaysGo(series: Series, starts: string[]): string {
  return starts.length === 1
    ? `The event on ${namesOf(series, starts)} was edited on its own. It is not in the new rule and is removed.`
    : `${starts.length} events were edited on their own. They are not in the new rule and are removed: ${namesOf(series, starts)}.`;
}

/** What to ask before a new rule takes days away that somebody could miss, if anything. */
export function questionBefore(
  series: Series,
  next: RecurrenceConfig,
  days: SeriesDays,
  { firstStart, removedStarts }: RulePreview,
): RuleQuestion | undefined {
  const { firstKey, zone } = days;
  const lastKey = lastDayLeft(series.recurrence, next, days);

  if (next.pattern === "none") {
    const staysAlone =
      !lastKey && removedStarts.length === 0 && instantDayKey(firstStart, zone) === firstKey;
    if (staysAlone) return undefined;
    return {
      title: "Stop repeating?",
      message: `Only ${dayOf(series, firstStart)} stays and all other days are removed.`,
      confirmLabel: "Stop repeating",
    };
  }

  if (lastKey) {
    const clock = clockOf(new Date(series.startTime), zone);
    const lastDay = dayOf(series, instantAtClock(lastKey, clock, zone).toISOString());
    const earlier = removedStarts.filter((start) => instantDayKey(start, zone) <= lastKey);
    const ends = `${lastDay} becomes the last day and all later days are removed.`;
    return {
      title: "End the series earlier?",
      message: earlier.length > 0 ? `${ends} ${editedDaysGo(series, earlier)}` : ends,
      confirmLabel: "Remove later days",
    };
  }

  if (removedStarts.length === 0) return undefined;
  const one = removedStarts.length === 1;
  return {
    title: one ? "Remove an edited event?" : "Remove edited events?",
    message: editedDaysGo(series, removedStarts),
    confirmLabel: one ? "Remove event" : "Remove events",
  };
}
