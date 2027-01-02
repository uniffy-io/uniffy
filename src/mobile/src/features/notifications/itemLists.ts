/** What names an item away from its own page: lists, previews and the recent items. */

import type { QueryClient } from "@tanstack/react-query";
import { ContentType } from "@uniffy/proto/common/v1/common_pb";
import { readNoteListsAgain } from "@features/notes/noteListSync";
import { readSoon } from "@features/notifications/readSoon";
import { taskSetChanged } from "@features/projects/taskSetSync";
import { isGone } from "@shared/lib/failedRead";

/** The first part of each query that lists items of a kind. Notes have `noteListSync`. */
const LISTS: Partial<Record<ContentType, readonly string[]>> = {
  [ContentType.PROJECT]: ["projects"],
  [ContentType.CALENDAR]: ["calendars", "events-range"],
  [ContentType.CALENDAR_EVENT]: ["events-range"],
  [ContentType.FILE]: ["files", "files-tree"],
  [ContentType.FOLDER]: ["files", "files-tree"],
  [ContentType.AGENT]: ["agents"],
  [ContentType.ROOM]: ["rooms", "rooms-available"],
};
const EVERY_KIND = ["recent-items", "bookmark-items"];
export const ITEM_LISTS = [...new Set([...Object.values(LISTS).flat(), ...EVERY_KIND])];

const KIND_OF_PAGE: Record<string, ContentType> = {
  note: ContentType.NOTE,
  project: ContentType.PROJECT,
  task: ContentType.TASK,
  event: ContentType.CALENDAR_EVENT,
  file: ContentType.FILE,
};

/** Reads the lists of a kind again. Only the ones on screen read now. */
export function readItemLists(
  client: QueryClient,
  organizationId: string,
  contentType: ContentType,
): Promise<unknown> {
  return Promise.all(
    [...(LISTS[contentType] ?? []), ...EVERY_KIND].map((list) =>
      client.invalidateQueries({ queryKey: [list, organizationId] }),
    ),
  );
}

/** Reads the lists again a moment later, once for many items. */
export function itemListsChanged(
  client: QueryClient,
  organizationId: string,
  contentType: ContentType,
): void {
  readSoon(`lists:${organizationId}:${contentType}`, () =>
    readItemLists(client, organizationId, contentType),
  );
}

/** A page that finds its item gone tells it to the lists, since the server does not for every kind. */
export function followGoneItems(client: QueryClient, organizationId: string): () => void {
  return client.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "error") return;
    const { queryKey, state } = event.query;
    const contentType = KIND_OF_PAGE[String(queryKey[0])];
    if (!contentType || queryKey[1] !== organizationId || !isGone(event.action.error)) return;
    itemListsChanged(client, organizationId, contentType);
    if (contentType === ContentType.NOTE) readNoteListsAgain(client, organizationId);
    const { projectId } = (state.data ?? {}) as { projectId?: string };
    if (contentType === ContentType.TASK && projectId)
      taskSetChanged(client, organizationId, projectId);
  });
}
