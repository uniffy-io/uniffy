import { useCallback, useEffect, useRef } from "react";
import { useFocusEffect } from "expo-router";

type Query = { refetch: (options: { cancelRefetch: boolean }) => unknown };

/** Reads again each time the page comes back to the front, for a list whose changes nobody tells. */
export function useReadOnReturn(query: Query): void {
  const newest = useRef(query);
  useEffect(() => {
    newest.current = query;
  });
  const wasOpen = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (wasOpen.current) void newest.current.refetch({ cancelRefetch: false });
      wasOpen.current = true;
    }, []),
  );
}
