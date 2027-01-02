/** What the events of the notification stream change in the query cache. */

import type { QueryClient } from "@tanstack/react-query";
import {
  StreamNotificationsResponse_EventType,
  type StreamNotificationsResponse,
} from "@uniffy/proto/notifications/v1/notifications_pb";
import { ContentType } from "@uniffy/proto/common/v1/common_pb";
import { syncStorageSeeds } from "@core/auth/storageKey";
import { ITEM_LISTS, itemListsChanged } from "@features/notifications/itemLists";
import { noteAccessChanged, readNoteListsAgain } from "@features/notes/noteListSync";
import { allTaskSetsChanged, dropTaskSet, taskSetChanged } from "@features/projects/taskSetSync";
import { idFromUrn, urnTypeOf } from "@shared/lib/contentTypes";
import { accessRequest } from "@shared/mentions/mentionState";
import { mentionStates } from "@shared/mentions/mentionStore";

export interface NotificationEvents {
  apply(event: StreamNotificationsResponse): void;
  /** The stream ended; whatever is published until the next READY is lost. */
  disconnected(): void;
}

export function followNotificationEvents(
  orgId: string,
  queryClient: QueryClient,
): NotificationEvents {
  // The first READY opens the stream. Every later one follows a gap.
  let mayHaveMissedEvents = false;
  return {
    apply(event) {
      if (event.eventType === StreamNotificationsResponse_EventType.READY) {
        if (mayHaveMissedEvents) recoverMissedEvents(orgId, queryClient);
        // Also the first time: the seed was read before the stream could tell of a change.
        void syncStorageSeeds();
        mayHaveMissedEvents = true;
        return;
      }
      applyNotificationEvent(orgId, queryClient, event);
    },
    disconnected() {
      mayHaveMissedEvents = true;
    },
  };
}

/** Every query an event would have changed. Only the ones on screen are read again now. */
function recoverMissedEvents(orgId: string, queryClient: QueryClient) {
  for (const queryKey of [
    ["notifications", "feed", orgId],
    ["notifications", "unread-count", orgId],
    ["timer", orgId],
    ["my-week", orgId],
    ["presence", orgId],
    ["project", orgId],
    ["note", orgId],
    ["task", orgId],
    ["event", orgId],
    ["file", orgId],
    ...ITEM_LISTS.map((list) => [list, orgId]),
  ]) {
    void queryClient.invalidateQueries({ queryKey });
  }
  allTaskSetsChanged(queryClient, orgId);
  readNoteListsAgain(queryClient, orgId);
  mentionStates.refresh();
}

function applyNotificationEvent(
  orgId: string,
  queryClient: QueryClient,
  event: StreamNotificationsResponse,
) {
  switch (event.eventType) {
    case StreamNotificationsResponse_EventType.PRESENCE_CHANGED: {
      const pc = event.presenceChanged;
      if (pc) applyPresenceChange(queryClient, orgId, pc.userId, pc.status);
      break;
    }
    case StreamNotificationsResponse_EventType.STORAGE_KEY_CHANGED: {
      void syncStorageSeeds();
      break;
    }
    case StreamNotificationsResponse_EventType.TIMER_CHANGED: {
      void queryClient.invalidateQueries({ queryKey: ["timer", orgId] });
      // A stop elsewhere wrote an entry into the week.
      void queryClient.invalidateQueries({ queryKey: ["my-week", orgId] });
      break;
    }
    case StreamNotificationsResponse_EventType.NEW_NOTIFICATION: {
      void queryClient.invalidateQueries({ queryKey: ["notifications", "feed", orgId] });
      void queryClient.invalidateQueries({ queryKey: ["notifications", "unread-count", orgId] });
      break;
    }
    case StreamNotificationsResponse_EventType.CONTENT_ACCESS_CHANGED: {
      const change = event.contentAccessChanged;
      if (!change) break;
      if (change.contentType === ContentType.PROJECT) {
        applyProjectChange(queryClient, orgId, change.contentId, change.action);
      }
      if (movesAccess(change.action)) applyAccessChange(queryClient, orgId, change);
      // What lies inside of an item opens and closes with it, so everything on screen is asked about.
      if (movesAccess(change.action)) mentionStates.refresh();
      break;
    }
    case StreamNotificationsResponse_EventType.MENTION_STATE_CHANGED: {
      const change = event.mentionStateChanged;
      if (!change) break;
      mentionStates.patch(change.urn, change.changes);
      if (change.changes["urn_status"] === "DELETED") applyDeletion(queryClient, orgId, change.urn);
      break;
    }
    case StreamNotificationsResponse_EventType.ACCESS_REQUEST_CHANGED: {
      const change = event.accessRequestChanged;
      if (change) {
        const request = accessRequest(change.state, change.canRequestAgainAt);
        mentionStates.requested(change.requestedUrn, request);
      }
      break;
    }
    default:
      break;
  }
}

/** Changes inside of a project are told the same way, and nobody gains or loses it by them. */
function movesAccess(action: string): boolean {
  return action !== "views_changed" && action !== "tasks_changed";
}

/** An open page offers what the person may do with its item now. */
function applyAccessChange(
  queryClient: QueryClient,
  orgId: string,
  { contentType, contentId }: { contentType: ContentType; contentId: string },
) {
  itemListsChanged(queryClient, orgId, contentType);
  switch (contentType) {
    case ContentType.NOTE:
      noteAccessChanged(queryClient, orgId, contentId);
      break;
    case ContentType.PROJECT:
      // A task is open to whom its project is open.
      void queryClient.invalidateQueries({ queryKey: ["project", orgId, contentId] });
      void queryClient.invalidateQueries({ queryKey: ["task", orgId] });
      break;
    case ContentType.CALENDAR:
    case ContentType.CALENDAR_EVENT:
      void queryClient.invalidateQueries({ queryKey: ["event", orgId] });
      break;
    case ContentType.FILE:
      void queryClient.invalidateQueries({ queryKey: ["file", orgId, contentId] });
      break;
  }
}

/** A folder in the trash, and what was erased, is told to its mentions only. */
function applyDeletion(queryClient: QueryClient, orgId: string, urn: string) {
  const contentType = ContentType[(urnTypeOf(urn) ?? "") as keyof typeof ContentType];
  if (contentType === undefined) return;
  itemListsChanged(queryClient, orgId, contentType);
  if (contentType === ContentType.NOTE) noteAccessChanged(queryClient, orgId, idFromUrn(urn));
}

function applyProjectChange(
  queryClient: QueryClient,
  orgId: string,
  projectId: string,
  action: string,
) {
  if (action === "revoked") dropTaskSet(queryClient, orgId, projectId);
  // Any other change of access counts as well: the next read tells whether the project is still open.
  else if (action !== "views_changed") taskSetChanged(queryClient, orgId, projectId);
}

// Presence is cached per requested id-set (key: ["presence", org, ids.join(",")]).
// Patch every live entry for this org whose id-set includes the user, so the
// online dot flips instantly wherever it shows instead of waiting for the poll.
// The server only pushes online/away transitions; offline still rides the poll
// (it expires by TTL server-side and is never published).
function applyPresenceChange(
  queryClient: QueryClient,
  orgId: string,
  userId: string,
  status: string,
) {
  const entries = queryClient.getQueriesData<Record<string, string>>({ queryKey: ["presence"] });
  for (const [key, value] of entries) {
    if (key[1] !== orgId) continue;
    const idsPart = key[2];
    if (typeof idsPart !== "string") continue;
    if (!idsPart.split(",").includes(userId)) continue;
    queryClient.setQueryData(key, { ...value, [userId]: status });
  }
}
