import type { QueryClient } from "@tanstack/react-query";
import type { UnreadCountPayload } from "@uniffy/proto/chat/v1/chat_stream_pb";

export interface UnreadEntry {
  unread: number;
  mentions: number;
  lastReadMessageId?: string;
  firstUnreadMessageId?: string;
  /** Newest message these counts know of. */
  latestMessageId?: string;
}

export type UnreadMap = Record<string, UnreadEntry>;

/**
 * Brings an event into the counts. They are read again when that leaves a doubt: a running read may
 * have looked before the event, and one that saw its message may have counted just before it.
 */
export function receiveUnreadCount(
  client: QueryClient,
  organizationId: string,
  payload: UnreadCountPayload,
): void {
  const queryKey = ["chat", "unread", organizationId];
  const counts = client.getQueryData<UnreadMap>(queryKey);
  const isNews = !!counts && !isCounted(counts, payload);
  if (isNews) client.setQueryData(queryKey, applyUnreadCount(counts, payload));
  if (!isNews || client.isFetching({ queryKey, exact: true }))
    void client.invalidateQueries({ queryKey, exact: true });
}

/** Whether a read already saw the message of this event. Message ids rise with time. */
function isCounted(counts: UnreadMap, { absolute, channelId, messageId }: UnreadCountPayload) {
  const latest = counts[channelId]?.latestMessageId;
  return !absolute && !!messageId && !!latest && messageId <= latest;
}

export function applyUnreadCount(current: UnreadMap, payload: UnreadCountPayload): UnreadMap {
  const previous = current[payload.channelId] ?? { unread: 0, mentions: 0 };
  return {
    ...current,
    [payload.channelId]: {
      ...previous,
      unread: payload.absolute ? payload.unreadCount : previous.unread + payload.unreadCount,
      mentions: payload.absolute ? payload.mentionCount : previous.mentions + payload.mentionCount,
      ...(payload.lastReadMessageId !== undefined
        ? { lastReadMessageId: payload.lastReadMessageId }
        : {}),
      ...(payload.firstUnreadMessageId !== undefined
        ? { firstUnreadMessageId: payload.firstUnreadMessageId }
        : {}),
      ...(payload.messageId ? { latestMessageId: payload.messageId } : {}),
    },
  };
}
