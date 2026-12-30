import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { SealedRecents } from "@/shared/crypto/sealedRecents";

const NO_ITEMS: readonly never[] = Object.freeze([]);

/** Shows what the tab holds at once and reads the device again whenever `open` changes. */
export function useSealedRecents<T>(
  recents: SealedRecents<T>,
  organizationId: string | null | undefined,
  userId: string | null | undefined,
  open = true,
): readonly T[] {
  useEffect(() => {
    if (organizationId && userId) void recents.refresh({ organizationId, userId });
  }, [recents, organizationId, userId, open]);

  const read = useCallback(
    () => (organizationId && userId ? recents.items({ organizationId, userId }) : NO_ITEMS),
    [recents, organizationId, userId],
  );
  return useSyncExternalStore(recents.subscribe, read, read);
}
