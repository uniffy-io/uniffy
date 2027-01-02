export const OCCURRENCE_ID_SEPARATOR = "__occurrence__";

export function occurrenceEventId(masterId: string, occurrenceDate: string): string {
  return `${masterId}${OCCURRENCE_ID_SEPARATOR}${occurrenceDate}`;
}

/**
 * Expanded occurrences carry `<masterId>__occurrence__<date>` as their id. Cross-domain RPCs
 * (attachments, sharing) parse the id as a UUID, so they need the series row instead.
 */
export function masterEventId(eventId: string): string {
  const index = eventId.indexOf(OCCURRENCE_ID_SEPARATOR);
  return index === -1 ? eventId : eventId.slice(0, index);
}

/** The day an expanded occurrence is named by. The series row carries none. */
export function occurrenceDateOf(eventId: string): string | undefined {
  return eventId.split(OCCURRENCE_ID_SEPARATOR)[1];
}
