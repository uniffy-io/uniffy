import { useMemo, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useAuth } from "@core/providers/AuthContext";
import { SearchResultType } from "@uniffy/proto/search/v1/search_pb";
import { useTaskKeyLookup } from "@features/projects/useTaskKeyLookup";
import type { SearchScope } from "@features/search/searchScopes";
import { bookmarksApi } from "@features/bookmarks/bookmarksApi";
import { useToggleBookmark } from "@features/bookmarks/useBookmarks";
import { searchApi } from "@features/search/searchApi";
import { withFilters } from "@features/search/searchFilters";
import type { SearchFilters } from "@features/search/searchFilters";
import type { ParsedQuery } from "@features/search/searchQuery";
import { parseSearchQuery } from "@features/search/searchQuery";
import {
  domainToTypeFilters,
  searchResultToPlain,
  withNamedTask,
} from "@features/search/searchSerializer";
import { useDebouncedValue } from "@shared/hooks/useDebouncedValue";

const DEBOUNCE_MS = 220;
const RESULT_LIMIT = 40;

function hasContent({ text, types, tags, myContentOnly }: ParsedQuery): boolean {
  return !!text || types.length > 0 || tags.length > 0 || myContentOnly;
}

/** Results for the text of the search field, with `type:`, `tag:` and `is:mine` read out of it. */
export function useContentSearch(query: string, scope: SearchScope, filters: SearchFilters) {
  const { organizationId } = useAuth();
  const findByKey = useTaskKeyLookup();
  const typed = useMemo(() => withFilters(parseSearchQuery(query), filters), [query, filters]);
  const settled = useDebouncedValue(query, DEBOUNCE_MS);
  const parsed = useMemo(() => withFilters(parseSearchQuery(settled), filters), [settled, filters]);
  const active = hasContent(typed);

  const results = useQuery({
    queryKey: ["content-search", organizationId, parsed, scope],
    enabled: !!organizationId && active && hasContent(parsed),
    // The last results stay while the next ones load, or the list would blink on every letter.
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) => {
      const scopeTypes = scope === "all" ? [] : domainToTypeFilters(scope);
      const typeFilters = [...new Set([...parsed.types, ...scopeTypes])];
      const wantsTasks = typeFilters.length === 0 || typeFilters.includes(SearchResultType.TASK);
      const filtered = parsed.tags.length > 0 || parsed.myContentOnly;
      const [named, response] = await Promise.all([
        wantsTasks && !filtered ? findByKey(parsed.text, signal) : null,
        searchApi.search(
          {
            organizationId: organizationId!,
            query: parsed.text,
            typeFilters,
            tagFilters: parsed.tags,
            myContentOnly: parsed.myContentOnly,
            limit: RESULT_LIMIT,
          },
          { signal },
        ),
      ]);
      return withNamedTask(named, response.items.map(searchResultToPlain));
    },
  });

  return { ...results, active, parsed: typed };
}

/** Which of the results are bookmarked, with the taps of this visit on top of the stored state. */
export function useResultBookmarks(urns: string[]) {
  const { organizationId } = useAuth();
  const toggleBookmark = useToggleBookmark();
  const [tapped, setTapped] = useState<Record<string, boolean>>({});
  const stored = useQuery({
    queryKey: ["bookmark-check", organizationId, "results", urns],
    enabled: !!organizationId && urns.length > 0,
    placeholderData: keepPreviousData,
    queryFn: async () =>
      (await bookmarksApi.bulkCheckBookmarks({ organizationId: organizationId!, urns }))
        .bookmarkedUrns,
  }).data;

  const isBookmarked = (urn: string) => tapped[urn] ?? stored?.[urn] ?? false;
  const toggle = (urn: string) => {
    const before = isBookmarked(urn);
    setTapped((current) => ({ ...current, [urn]: !before }));
    toggleBookmark.mutate(urn, {
      onError: () => setTapped((current) => ({ ...current, [urn]: before })),
    });
  };
  return { isBookmarked, toggle };
}
