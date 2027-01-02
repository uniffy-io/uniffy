import { useIsFocused } from "expo-router";

type Interval = number | false;

/**
 * `refetchInterval` for a query of a page. Under another page or in a tab that is not open the page
 * stays mounted, and nobody reads the answers there.
 */
export function usePageInterval(interval: () => Interval): () => Interval {
  const focused = useIsFocused();
  return () => (focused ? interval() : false);
}
