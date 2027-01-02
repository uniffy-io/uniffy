import { useEffect, useLayoutEffect, useRef } from "react";
import { queryClient } from "@core/api/queryClient";

/**
 * Asks again for what is stale in a tab that is opened again. Its pages stay mounted, so they do
 * not do it on their own. The pages of the other tabs wait for their turn.
 */
export function useRefreshOnReturn(tabKey: string): void {
  const opened = useRef(new Set<string>());
  const openTab = useRef(tabKey);
  /** The tab that was open when the reader of a query came up, which is the one it is in. */
  const tabOf = useRef(new WeakMap<object, string>());

  // Before the effects in which the pages of a tab start to read.
  useLayoutEffect(() => {
    openTab.current = tabKey;
  }, [tabKey]);
  useLayoutEffect(
    () =>
      queryClient.getQueryCache().subscribe((event) => {
        if (event.type !== "observerAdded" || tabOf.current.has(event.observer)) return;
        tabOf.current.set(event.observer, openTab.current);
      }),
    [],
  );

  useEffect(() => {
    if (opened.current.has(tabKey)) {
      void queryClient.refetchQueries({
        type: "active",
        stale: true,
        predicate: ({ observers }) =>
          observers.some((observer) => tabOf.current.get(observer) === tabKey),
      });
    }
    opened.current.add(tabKey);
  }, [tabKey]);
}
