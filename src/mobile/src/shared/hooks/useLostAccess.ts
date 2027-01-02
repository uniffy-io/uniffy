import { useEffect, useRef } from "react";
import { isGone } from "@shared/lib/failedRead";
import type { RealtimeStatus } from "@shared/realtime/protocol";

type Read = { data: unknown; error: unknown; refetch: () => unknown };

/**
 * Whether an open item was deleted or is closed to its person by now. The live text hears of it
 * first, in both directions, and then the reads of the page are asked, which also tells the lists
 * that name the item.
 */
export function useLostAccess(
  status: RealtimeStatus,
  reads: readonly Read[],
  /** The delete button of the page, which leads back by itself. */
  deletion: { isPending: boolean; isSuccess: boolean },
): boolean {
  const isRefused = status === "access_lost";
  const wasRefused = useRef(false);
  const newest = useRef(reads);
  useEffect(() => {
    newest.current = reads;
  });
  useEffect(() => {
    if (isRefused === wasRefused.current) return;
    wasRefused.current = isRefused;
    for (const { refetch } of newest.current) void refetch();
  }, [isRefused]);
  if (deletion.isPending || deletion.isSuccess) return false;
  return isRefused || reads.some(({ data, error }) => data !== undefined && isGone(error));
}
