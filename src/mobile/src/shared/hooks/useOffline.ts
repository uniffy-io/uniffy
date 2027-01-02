import { useSyncExternalStore } from "react";
import { isOffline, subscribeOffline } from "@core/api/offline";

/** True once the phone has had no network for a moment, until it is back. */
export function useOffline(): boolean {
  return useSyncExternalStore(subscribeOffline, isOffline, isOffline);
}
