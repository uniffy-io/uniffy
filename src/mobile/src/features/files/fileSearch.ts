import { infiniteQueryOptions, keepPreviousData } from "@tanstack/react-query";
import { SearchResultType } from "@uniffy/proto/search/v1/search_pb";
import { searchApi } from "@features/search/searchApi";
import { searchHitToRow, type FileRow } from "@features/files/fileSerializer";
import type { FilesScope } from "@features/files/folderFiles";

export const FILE_SEARCH_PAGE_SIZE = 50;
export const FILE_SEARCH_DEBOUNCE_MS = 300;

export interface FileSearchParams {
  organizationId: string | null;
  // Null searches every folder: root files carry no folder id to filter on.
  folderId: string | null;
  scope: FilesScope;
  term: string;
}

export interface FileSearchPage {
  files: FileRow[];
  nextOffset?: number;
}

/** File names in one folder through workspace search, which authorizes every hit in PostgreSQL. */
export function fileSearchOptions({ organizationId, folderId, scope, term }: FileSearchParams) {
  return infiniteQueryOptions({
    // Leads with "files" so every file mutation's ["files"] invalidation reaches it.
    queryKey: ["files", organizationId, "search", folderId, scope, term],
    enabled: !!organizationId && term.length > 0,
    initialPageParam: 0,
    queryFn: async ({ pageParam, signal }): Promise<FileSearchPage> => {
      const response = await searchApi.search(
        {
          organizationId: organizationId!,
          query: term,
          typeFilters: [SearchResultType.FILE],
          metadataFilters: folderId ? { folder_id: folderId } : {},
          myContentOnly: scope === "personal",
          nameMatchesOnly: true,
          limit: FILE_SEARCH_PAGE_SIZE,
          offset: pageParam,
        },
        { signal },
      );
      return {
        files: response.items.map(searchHitToRow),
        nextOffset: response.hasMore ? response.nextOffset : undefined,
      };
    },
    getNextPageParam: (page) => page.nextOffset,
    // The previous term's hits stay up while the next term loads, instead of an empty list.
    placeholderData: keepPreviousData,
  });
}
