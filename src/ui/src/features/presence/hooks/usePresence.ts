import { useEffect } from "react";
import { isUuid } from "@/shared/utils/uuid";
import { useAppSelector } from "@/app/hooks";
import { getStoreRef } from "@/app/storeRef";
import { showsPresenceOf } from "@/features/presence/store/peopleOnScreen";
import { fetchBulkPresence } from "@/features/presence/store/presenceThunks";
import type { AppDispatch, RootState } from "@/app/store";

// 150ms debounce coalesces concurrent usePresence callers into one bulk RPC.
const pendingUserIds = new Set<string>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function flushPendingPresence() {
  flushTimer = null;
  if (pendingUserIds.size === 0) return;

  const store = getStoreRef();
  if (!store) return;

  const state = store.getState() as RootState;
  const organizationId = state.auth.currentOrganizationId;
  if (!organizationId) return;

  // Drop any IDs that arrived in the store while debouncing.
  const ids = [...pendingUserIds].filter((id) => !(id in state.presence.statuses));
  pendingUserIds.clear();

  if (ids.length === 0) return;

  (store.dispatch as AppDispatch)(fetchBulkPresence({ organizationId, userIds: ids }));
}

function requestPresence(userId: string) {
  pendingUserIds.add(userId);
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(flushPendingPresence, 150);
}

/** Returns 'offline' while the bulk fetch is in flight. */
export function usePresence(userId: string): string {
  const status = useAppSelector((state) => state.presence.statuses[userId]);
  // Backend raises INVALID_ARGUMENT on non-UUID subjects (agents, placeholders).
  const hasPresence = isUuid(userId);

  useEffect(() => (hasPresence ? showsPresenceOf(userId) : undefined), [userId, hasPresence]);

  useEffect(() => {
    if (hasPresence && status === undefined) requestPresence(userId);
  }, [userId, hasPresence, status]);

  return status ?? "offline";
}
