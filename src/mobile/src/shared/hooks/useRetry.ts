import { useQueryClient } from "@tanstack/react-query";
import { usePending } from "@shared/hooks/usePending";

/**
 * The action of a "Try again" button, and whether its read is still under way. An outage fails
 * several parts of a page at once, so one press asks again for all that failed.
 */
export function useRetry(onRetry: (() => unknown) | undefined): [() => void, boolean] {
  const queryClient = useQueryClient();
  return usePending(() => {
    const asked = onRetry?.();
    void queryClient.refetchQueries(
      { type: "active", predicate: ({ state }) => state.status === "error" },
      { cancelRefetch: false },
    );
    return asked;
  });
}
