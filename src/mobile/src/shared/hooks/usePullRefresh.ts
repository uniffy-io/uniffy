import { useState } from "react";
import { isOffline } from "@core/api/offline";

/**
 * `refresh` of a scroll component. The spinner follows the pull and not the query, which also
 * fetches on its own and would push the page down each time.
 */
export function usePullRefresh(load: () => Promise<unknown>) {
  const [refreshing, setRefreshing] = useState(false);
  const onRefresh = () => {
    // The reads would wait for the network, and the spinner with them.
    if (isOffline()) return;
    setRefreshing(true);
    void load().finally(() => setRefreshing(false));
  };
  return { refreshing, onRefresh };
}
