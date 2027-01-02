import { OCCURRENCE_SEPARATOR, type SerializedEvent } from "@features/calendar/calendarSerializer";
import { isUuid } from "@shared/lib/uuid";

/**
 * What an id of a page stands for. A day of a series is no row of its own. A day that was edited is
 * one, and it left the series.
 */
export function eventRow(
  id: string | undefined,
  event: Pick<SerializedEvent, "id" | "recurrence" | "detailsHidden"> | undefined,
) {
  const [seriesId, openedDate] = (id ?? "").split(OCCURRENCE_SEPARATOR);
  const rowId = event?.id.split(OCCURRENCE_SEPARATOR)[0] ?? seriesId;
  const isSeries = !!event?.recurrence;
  return {
    rowId,
    isSeries,
    occurrenceDate: isSeries ? openedDate : undefined,
    /** The server opens no live document for a series, since a change of it asks for its reach. */
    hasLiveDescription: !!event && !isSeries && !event.detailsHidden && isUuid(rowId),
  };
}
