import { infiniteQueryOptions, type InfiniteData } from "@tanstack/react-query";
import { FileSortField, FileViewScope } from "@uniffy/proto/files/v1/files_pb";
import { filesApi } from "@features/files/filesApi";
import { fileToRow, type FileRow } from "@features/files/fileSerializer";

export type FilesScope = "all" | "personal";
export type FilesSortKey = "name" | "size";
export type SortDir = "asc" | "desc";

export const FOLDER_FILES_PAGE_SIZE = 50;
// A refetch walks every loaded page in turn, so a deep list keeps its rows on a return to the
// app and refreshes on pull, which starts over from one page.
export const FOCUS_REFETCH_MAX_PAGES = 3;

const SORT_FIELDS: Record<FilesSortKey, FileSortField> = {
  name: FileSortField.FILENAME,
  size: FileSortField.SIZE,
};

export interface FolderFilesParams {
  organizationId: string | null;
  userId: string | null;
  // Null lists the root.
  folderId: string | null;
  scope: FilesScope;
  sortKey: FilesSortKey;
  sortDir: SortDir;
}

export interface FolderFilesPage {
  files: FileRow[];
  nextCursor?: string;
}

export function folderFilesOptions({
  organizationId,
  userId,
  folderId,
  scope,
  sortKey,
  sortDir,
}: FolderFilesParams) {
  return infiniteQueryOptions({
    // Leads with "files" so every file mutation's ["files"] invalidation reaches it.
    queryKey: ["files", organizationId, userId, "folder", folderId, scope, sortKey, sortDir],
    enabled: !!organizationId && (scope === "all" || !!userId),
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }): Promise<FolderFilesPage> => {
      const response = await filesApi.listFiles(
        {
          organizationId: organizationId!,
          folderId: folderId ?? undefined,
          viewScope: FileViewScope.ALL,
          // "My files only" is what the caller owns, open to the org or not:
          // the same rule the personal folder tree applies.
          filter: scope === "personal" ? { ownerIds: [userId!] } : undefined,
          sortField: SORT_FIELDS[sortKey],
          sortOrder: sortDir,
          pageSize: FOLDER_FILES_PAGE_SIZE,
          cursor: pageParam,
        },
        { signal },
      );
      return {
        files: response.files.map(fileToRow),
        nextCursor: response.nextCursor || undefined,
      };
    },
    getNextPageParam: (page) => page.nextCursor,
    refetchOnWindowFocus: (query) =>
      (query.state.data?.pages.length ?? 0) <= FOCUS_REFETCH_MAX_PAGES,
  });
}

/** Keeps the first loaded page only, so the next refetch asks for one page instead of every loaded one. */
export function firstPageOnly<TPage, TParam>(
  data: InfiniteData<TPage, TParam> | undefined,
): InfiniteData<TPage, TParam> | undefined {
  return data && { pages: data.pages.slice(0, 1), pageParams: data.pageParams.slice(0, 1) };
}

/**
 * Loaded files in server order, filtered by a lowercased name query. A file
 * renamed or resized between page fetches can come back on a later page too;
 * the first occurrence wins so list keys stay unique.
 */
export function folderFileRows(
  data: { pages: readonly { files: FileRow[] }[] } | undefined,
  query: string,
): FileRow[] {
  const seen = new Set<string>();
  const rows: FileRow[] = [];
  for (const page of data?.pages ?? []) {
    for (const file of page.files) {
      if (seen.has(file.id)) continue;
      seen.add(file.id);
      if (query && !file.name.toLowerCase().includes(query)) continue;
      rows.push(file);
    }
  }
  return rows;
}
