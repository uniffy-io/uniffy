import { onAuthBoundary } from "@core/auth/sessionEvents";
import { createValueStore, useStoreValue } from "@shared/lib/valueStore";

const KEPT = 5;

/** Words of somebody's search say a lot about them, so they are gone with the app. */
const searches = createValueStore<string[]>([]);
onAuthBoundary(() => searches.set([]));

export function rememberSearch(query: string): void {
  const text = query.trim();
  if (!text) return;
  const others = searches.get().filter((other) => other.toLowerCase() !== text.toLowerCase());
  searches.set([text, ...others].slice(0, KEPT));
}

export const forgetSearches = () => searches.set([]);

export const useRecentSearches = () => useStoreValue(searches);
