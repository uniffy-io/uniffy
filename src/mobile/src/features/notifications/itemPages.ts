/** What the open page of an item reads. */

import type { Query, QueryClient } from "@tanstack/react-query";
import { ContentType } from "@uniffy/proto/common/v1/common_pb";
import { OCCURRENCE_SEPARATOR, type SerializedEvent } from "@features/calendar/calendarSerializer";
import { readSoon } from "@features/notifications/readSoon";

/** The first part of each query of a page. The organization and the id of the item follow. */
const PAGES: Partial<Record<ContentType, readonly string[]>> = {
  [ContentType.NOTE]: ["note"],
  [ContentType.PROJECT]: ["project"],
  [ContentType.TASK]: ["task", "task-activities", "task-worklogs"],
  [ContentType.CALENDAR]: ["event"],
  [ContentType.CALENDAR_EVENT]: ["event", "event-activities"],
  [ContentType.FILE]: ["file"],
};
export const ITEM_PAGES = [...new Set(Object.values(PAGES).flat())];

/** The page of a day can show its series, or the row of its own that an edited day has. */
function shows({ queryKey, state }: Query, contentType: ContentType, contentId: string): boolean {
  const event =
    queryKey[0] === "event" ? (state.data as Partial<SerializedEvent> | undefined) : undefined;
  if (contentType === ContentType.CALENDAR) return !event || event.calendarId === contentId;
  return [queryKey[2], event?.id, event?.recurrenceId].some(
    (id) => typeof id === "string" && id.split(OCCURRENCE_SEPARATOR)[0] === contentId,
  );
}

function pagesOf(organizationId: string, contentType: ContentType, contentId?: string) {
  const kinds = PAGES[contentType] ?? [];
  return {
    predicate: (query: Query) =>
      kinds.includes(String(query.queryKey[0])) &&
      query.queryKey[1] === organizationId &&
      (contentId === undefined || shows(query, contentType, contentId)),
  };
}

/** Somebody changed the item. Its page reads again a moment later, once for many events. */
export function itemPageChanged(
  client: QueryClient,
  organizationId: string,
  contentType: ContentType,
  contentId: string,
): void {
  const pages = pagesOf(organizationId, contentType, contentId);
  if (client.getQueryCache().findAll(pages).length === 0) return;
  readSoon(`page:${organizationId}:${contentType}:${contentId}`, () =>
    client.invalidateQueries(pages),
  );
}

/** Every open page of a kind. */
export function readItemPages(
  client: QueryClient,
  organizationId: string,
  contentType: ContentType,
): Promise<void> {
  return client.invalidateQueries(pagesOf(organizationId, contentType));
}
