import { useEffect, useRef } from "react";
import { isGone } from "@shared/lib/failedRead";
import type { RealtimeStatus } from "@shared/realtime/protocol";

/** An answer that opens the live text again while its socket refuses it must not go round for ever. */
const ASK_AGAIN_MS = 10_000;

type Read = { data: unknown; error: unknown; refetch: () => unknown };

/**
 * Whether an open item was deleted or is closed to its person by now. The live text hears of it
 * first, and then the reads of the page are asked, which also tells the lists that name the item.
 */
export function useLostAccess(
  status: RealtimeStatus,
  reads: readonly Read[],
  /** The delete button of the page, which leads back by itself. */
  deletion: { isPending: boolean; isSuccess: boolean },
): boolean {
  const isRefused = status === "access_lost";
  const newest = useRef(reads);
  useEffect(() => {
    newest.current = reads;
  });
  const askedAt = useRef(0);
  useEffect(() => {
    if (!isRefused || Date.now() - askedAt.current < ASK_AGAIN_MS) return;
    askedAt.current = Date.now();
    for (const { refetch } of newest.current) void refetch();
  }, [isRefused]);
  if (deletion.isPending || deletion.isSuccess) return false;
  return isRefused || reads.some(({ data, error }) => data !== undefined && isGone(error));
}
