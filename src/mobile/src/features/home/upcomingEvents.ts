import { OCCURRENCE_SEPARATOR } from "@features/calendar/calendarSerializer";
import type { SerializedEvent } from "@features/calendar/calendarSerializer";
import { eventDays, spanOf } from "@features/calendar/eventTimes";
import { zonedDayKey } from "@shared/lib/zonedTime";

export type UpcomingEvent = {
  event: SerializedEvent;
  /** The day to show it under, "YYYY-MM-DD". One that began earlier and still runs is under today. */
  dayKey: string;
};

/** One id for all dates of a series, a date that was edited on its own included. */
function seriesId({ id, recurrenceId }: SerializedEvent): string {
  return recurrenceId ?? id.split(OCCURRENCE_SEPARATOR)[0];
}

/**
 * The next events that have not ended, in the order of their days. A series shows its next date
 * only, or a daily meeting would leave no room for anything else.
 */
export function upcomingEvents(
  events: readonly SerializedEvent[],
  now: Date,
  limit: number,
): UpcomingEvent[] {
  const today = zonedDayKey(now);
  const shown = new Set<string>();
  return events
    .filter((event) =>
      // The instants of an all-day event are midnights of another zone, only its days count.
      event.isAllDay ? eventDays(event).endKey >= today : spanOf(event).end >= now,
    )
    .map((event) => {
      const { startKey } = eventDays(event);
      return { event, dayKey: startKey < today ? today : startKey };
    })
    .sort(
      (a, b) =>
        a.dayKey.localeCompare(b.dayKey) || a.event.startTime.localeCompare(b.event.startTime),
    )
    .filter(({ event }) => {
      const series = seriesId(event);
      if (shown.has(series)) return false;
      shown.add(series);
      return true;
    })
    .slice(0, limit);
}
