import { useCallback, useEffect, useRef } from "react";
import { useFocusEffect } from "expo-router";

type Query = {
  isStale: boolean;
  refetch: (options: { cancelRefetch: boolean }) => unknown;
};

/**
 * Reads again when the page comes back to the front, for what the server does not tell when others
 * change it. "stale" leaves an answer of the last seconds alone.
 */
export function useReadOnReturn(query: Query, when: "always" | "stale" = "always"): void {
  const isDue = when === "always" || query.isStale;
  const newest = useRef({ isDue, refetch: query.refetch });
  useEffect(() => {
    newest.current = { isDue, refetch: query.refetch };
  });
  const wasOpen = useRef(false);
  useFocusEffect(
    useCallback(() => {
      const { isDue, refetch } = newest.current;
      if (wasOpen.current && isDue) void refetch({ cancelRefetch: false });
      wasOpen.current = true;
    }, []),
  );
}
