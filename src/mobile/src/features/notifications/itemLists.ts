/** What names an item away from its own page: lists, previews and the recent items. */

import type { QueryClient } from "@tanstack/react-query";
import { ContentType } from "@uniffy/proto/common/v1/common_pb";
import { readNoteListsAgain } from "@features/notes/noteListSync";
import { taskSetChanged } from "@features/projects/taskSetSync";
import { isGone } from "@shared/lib/failedRead";

// An import tells of many items at once. The spread keeps many phones from asking together.
const DELAY_MS = 300;
const SPREAD_MS = 300;

/** The first part of each query that lists items of a kind. Notes have `noteListSync`. */
const LISTS: Partial<Record<ContentType, readonly string[]>> = {
  [ContentType.PROJECT]: ["projects"],
  [ContentType.CALENDAR]: ["calendars", "events-range"],
  [ContentType.CALENDAR_EVENT]: ["events-range"],
  [ContentType.FILE]: ["files", "files-tree"],
  [ContentType.FOLDER]: ["files", "files-tree"],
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

const waiting = new Map<string, ReturnType<typeof setTimeout>>();

/** Reads the lists again a moment later, once for many items. Only the ones on screen read now. */
export function itemListsChanged(
  client: QueryClient,
  organizationId: string,
  contentType: ContentType,
): void {
  const key = `${organizationId}:${contentType}`;
  if (waiting.has(key)) return;
  waiting.set(
    key,
    setTimeout(
      () => {
        waiting.delete(key);
        for (const list of [...(LISTS[contentType] ?? []), ...EVERY_KIND])
          void client.invalidateQueries({ queryKey: [list, organizationId] });
      },
      DELAY_MS + Math.random() * SPREAD_MS,
    ),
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
