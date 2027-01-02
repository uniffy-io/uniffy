import { liveNotification } from "@features/notifications/notificationSerializer";
import type { SerializedNotification } from "@features/notifications/notificationSerializer";
import { useLiveNames, useMentionState } from "@shared/mentions/mentionStore";

/** A notification with the names its item and its mentions have now. */
export function useLiveNotification(item: SerializedNotification): SerializedNotification {
  const source = useMentionState(item.sourceUrn);
  const liveNames = useLiveNames([item.title, item.body]);
  return liveNotification(item, source, liveNames);
}
