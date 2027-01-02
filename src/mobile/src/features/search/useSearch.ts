import { useState, useCallback, useRef, useEffect } from "react";
import { useAuth } from "@core/providers/AuthContext";
import { searchApi } from "@features/search/searchApi";
import { SearchResultType } from "@uniffy/proto/search/v1/search_pb";
import { useTaskKeyLookup } from "@features/projects/useTaskKeyLookup";
import {
  searchResultToPlain,
  domainToTypeFilters,
  withNamedTask,
} from "@features/search/searchSerializer";
import type { SerializedSearchResult } from "@features/search/searchSerializer";
import type { ReferenceScope } from "@features/search/searchScopes";
import { useOffline } from "@shared/hooks/useOffline";

const DEBOUNCE_MS = 200;

function typesOf(scope: ReferenceScope): SearchResultType[] {
  if (scope === "all") return [];
  if (scope === "people") return [SearchResultType.USER, SearchResultType.TEAM];
  return domainToTypeFilters(scope);
}

/** Finds whatever can be referenced. */
export function useSearch(firstFilter: ReferenceScope = "all") {
  const { organizationId } = useAuth();
  const findByKey = useTaskKeyLookup();
  const offline = useOffline();

  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SerializedSearchResult[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeFilter, setActiveFilter] = useState<ReferenceScope>(firstFilter);

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const performSearch = useCallback(
    async (searchQuery: string, filter: ReferenceScope) => {
      if (!searchQuery.trim() || !organizationId) {
        setResults([]);
        setIsLoading(false);
        return;
      }

      const { signal } = (abortRef.current = new AbortController());

      setIsLoading(true);
      setError(null);

      try {
        const typeFilters = typesOf(filter);
        const wantsTasks = filter === "all" || filter === "projects";

        const [named, response] = await Promise.all([
          wantsTasks ? findByKey(searchQuery, signal) : null,
          searchApi.search(
            { organizationId, query: searchQuery, typeFilters, limit: 30 },
            { signal },
          ),
        ]);
        if (signal.aborted) return;

        setResults(withNamedTask(named, response.items.map(searchResultToPlain)));
      } catch (err) {
        if (signal.aborted) return;
        setError(err instanceof Error ? err.message : "Search failed");
        setResults([]);
      } finally {
        if (!signal.aborted) setIsLoading(false);
      }
    },
    [organizationId, findByKey],
  );

  // Debounced fetch: results come from the server, so they cannot be derived in
  // render. Clearing them the moment the box empties is what keeps a stale hit
  // list from outliving the query that produced it.
  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    abortRef.current?.abort();

    if (!query.trim()) {
      // eslint-disable-next-line react/react-compiler
      setResults([]);
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    if (offline) return;

    debounceRef.current = setTimeout(() => {
      performSearch(query, activeFilter);
    }, DEBOUNCE_MS);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [query, activeFilter, offline, performSearch]);

  useEffect(() => {
    return () => {
      if (abortRef.current) abortRef.current.abort();
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  const clearResults = useCallback(() => {
    setQuery("");
    setResults([]);
    setError(null);
    setActiveFilter("all");
  }, []);

  return {
    query,
    setQuery,
    results,
    isLoading,
    error,
    activeFilter,
    setActiveFilter,
    clearResults,
    retry: () => performSearch(query, activeFilter),
  };
}
