import { Code, ConnectError } from "@connectrpc/connect";
import {
  formatCalendarDate,
  type SerializedRecurrence,
} from "@features/calendar/calendarSerializer";
import { eventZone, shiftDays, timeInput, type StoredTimes } from "@features/calendar/eventTimes";
import {
  endDateOn,
  lastDayLeft,
  ruleFromStart,
  type SeriesDays,
} from "@features/calendar/recurrenceRule";
import { addDaysToKey } from "@shared/lib/days";
import { instantFromZonedWall, zonedDayKey } from "@shared/lib/zonedTime";

const MAX_NAMED_DAYS = 3;

export const NO_RULE: SerializedRecurrence = { pattern: "NONE", interval: 1, daysOfWeek: [] };

/** A new rule in an edit of a series. Its days are those before the edit. */
export interface RuleChange {
  series: StoredTimes;
  /** The rule and the first day of the whole series. */
  whole: { rule: SerializedRecurrence; firstKey: string };
  /** The edited part of it, which begins at the open day for "this and following". */
  days: SeriesDays;
  from: SerializedRecurrence;
  to: SerializedRecurrence | undefined;
  /** How many days the same edit moves the series. */
  moved: number;
}

/** What the server would do to a series under another rule. */
export interface RulePreview {
  /** Start of the one event that stays when the series stops repeating. */
  firstStart: string;
  /** Starts of the events edited on their own that the rule removes. */
  removedStarts: string[];
}

/** `unsure` when the server cannot say which of the edited events go. */
export type EditedDays = RulePreview & { unsure?: boolean };

interface RuleQuestion {
  title: string;
  message: string;
  confirmLabel: string;
}

const changesPart = ({ whole, days }: RuleChange) => days.firstKey !== whole.firstKey;

function startOn({ series, days }: RuleChange, dayKey: string): Date {
  return instantFromZonedWall(dayKey, timeInput(new Date(series.startTime), days.zone), days.zone);
}

/**
 * The edited events a change removes. The server answers for a rule of the whole series only, so
 * a change of its later days asks for the events after the cut and for those the rule leaves out.
 */
export async function editedDaysLost(
  change: RuleChange,
  ask: (rule: SerializedRecurrence) => Promise<RulePreview>,
): Promise<EditedDays> {
  const { whole, days, to } = change;
  const firstStart = startOn(change, days.firstKey).toISOString();
  try {
    if (!changesPart(change)) return await ask(to ?? NO_RULE);
    const cut = endDateOn(addDaysToKey(days.firstKey, -1), days.zone);
    const { removedStarts: later } = await ask({ ...whole.rule, endDate: cut });
    if (!to || later.length === 0) return { firstStart, removedStarts: later };
    const rule = ruleFromStart(to, whole.firstKey, days.firstKey);
    if (!rule) return { firstStart, removedStarts: later, unsure: true };
    const lost = new Set((await ask(rule)).removedStarts);
    return { firstStart, removedStarts: later.filter((start) => lost.has(start)) };
  } catch (error) {
    // The app can be newer than the server.
    if (error instanceof ConnectError && error.code === Code.Unimplemented)
      return { firstStart, removedStarts: [], unsure: true };
    throw error;
  }
}

/** The page shows an all-day event on its own date and any other one on the clock of the reader. */
function dayOf(series: StoredTimes, start: Date | string): string {
  return formatCalendarDate(zonedDayKey(start, series.isAllDay ? eventZone(series) : undefined));
}

function editedDaysGo(series: StoredTimes, { removedStarts, unsure }: EditedDays): string {
  const count = removedStarts.length;
  if (count === 0)
    return unsure
      ? "Events that were edited on their own and are not in the new rule are removed."
      : "";
  const names = removedStarts.slice(0, MAX_NAMED_DAYS).map((start) => dayOf(series, start));
  const more = count - names.length;
  const named = more > 0 ? `${names.join("; ")} and ${more} more` : names.join("; ");
  if (count === 1) {
    const goes = unsure
      ? "It is removed if it is not in the new rule."
      : "It is not in the new rule and is removed.";
    return `The event on ${named} was edited on its own. ${goes}`;
  }
  const go = unsure
    ? "Those that are not in the new rule are removed"
    : "They are not in the new rule and are removed";
  return `${count} events were edited on their own. ${go}: ${named}.`;
}

/** What to ask before a new rule takes days away that somebody could miss, if anything. */
export function questionBefore(change: RuleChange, edited: EditedDays): RuleQuestion | undefined {
  const { series, from, to, days, moved } = change;
  const { firstKey, zone } = days;
  const { firstStart, removedStarts, unsure } = edited;
  const lastKey = lastDayLeft(from, to, days);
  const ends = (day: string) => `${day} becomes the last day and all later days are removed.`;

  if (!to) {
    const staysAlone =
      !lastKey && removedStarts.length === 0 && zonedDayKey(firstStart, zone) === firstKey;
    if (staysAlone) return undefined;
    const day = dayOf(series, shiftDays(new Date(firstStart), moved, zone));
    return {
      title: "Stop repeating?",
      message: changesPart(change)
        ? ends(day)
        : `Only ${day} stays and all other days are removed.`,
      confirmLabel: "Stop repeating",
    };
  }

  if (lastKey) {
    const earlier = removedStarts.filter((start) => zonedDayKey(start, zone) <= lastKey);
    const lastDay = dayOf(series, startOn(change, addDaysToKey(lastKey, moved)));
    return {
      title: "End the series earlier?",
      message:
        `${ends(lastDay)} ${editedDaysGo(series, { ...edited, removedStarts: earlier })}`.trim(),
      confirmLabel: "Remove later days",
    };
  }

  if (removedStarts.length === 0 && !unsure) return undefined;
  const one = removedStarts.length === 1;
  return {
    title: one ? "Remove an edited event?" : "Remove edited events?",
    message: editedDaysGo(series, edited),
    confirmLabel: one ? "Remove event" : "Remove events",
  };
}
