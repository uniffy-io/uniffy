import { useEffect } from "react";
import { addOnlineListener } from "@core/api/connectivity";
import { useOffline } from "@shared/hooks/useOffline";

/**
 * Loads something again when the network is back, for what is no query and so would not go on by
 * itself. True while it waits for that.
 */
export function useOnlineRetry(onRetry: (() => void) | undefined): boolean {
  const offline = useOffline();
  useEffect(() => {
    if (!onRetry) return;
    return addOnlineListener((online) => {
      if (online) onRetry();
    });
  }, [onRetry]);
  return offline && !!onRetry;
}
