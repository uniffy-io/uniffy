import { infiniteQueryOptions } from "@tanstack/react-query";
import { filesApi } from "@shared/files/filesApi";
import { fileToRow, type FileRow } from "@features/files/fileSerializer";
import { formatSize } from "@shared/media/serializedFile";
import { FOCUS_REFETCH_MAX_PAGES } from "@features/files/folderFiles";

export const TRASH_PAGE_SIZE = 50;

export interface TrashFolderRow {
  id: string;
  name: string;
  // Trashed direct children, as the server counts them.
  itemCount: number;
  size: string;
  /** Epoch seconds. */
  deletedAt?: number;
}

type TrashFileRow = FileRow & Pick<TrashFolderRow, "deletedAt">;

export interface TrashPage {
  folders: TrashFolderRow[];
  files: TrashFileRow[];
  nextCursor?: string;
}

export type TrashRow =
  | { kind: "folder"; folder: TrashFolderRow }
  | { kind: "file"; file: TrashFileRow };

const secondsOf = (time: { seconds: bigint } | undefined) => time && Number(time.seconds);

/**
 * Items deleted on their own, folders first, each most recently deleted first. A file trashed
 * with its folder comes back when the folder is restored, so it is not listed apart.
 */
export function trashItemsOptions(organizationId: string | null) {
  return infiniteQueryOptions({
    // Every trash mutation invalidates the "files-trash" prefix.
    queryKey: ["files-trash", organizationId],
    enabled: !!organizationId,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }): Promise<TrashPage> => {
      const response = await filesApi.listTrash(
        { organizationId: organizationId!, pageSize: TRASH_PAGE_SIZE, cursor: pageParam },
        { signal },
      );
      return {
        folders: response.folders.map((folder) => {
          const summary = response.folderSummaries[folder.id];
          return {
            id: folder.id,
            name: folder.name,
            itemCount: summary?.itemCount ?? 0,
            size: formatSize(Number(summary?.sizeBytes ?? 0n)),
            deletedAt: secondsOf(folder.deletedAt),
          };
        }),
        files: response.files.map((file) => ({
          ...fileToRow(file),
          deletedAt: secondsOf(file.deletedAt),
        })),
        nextCursor: response.nextCursor || undefined,
      };
    },
    getNextPageParam: (page) => page.nextCursor,
    refetchOnWindowFocus: (query) =>
      (query.state.data?.pages.length ?? 0) <= FOCUS_REFETCH_MAX_PAGES,
  });
}

/**
 * Loaded trash in server order. The server sends every folder before the first file, so page
 * order already puts folders first. A row restored and trashed again between page fetches can
 * come back on a later page; the first occurrence wins so list keys stay unique.
 */
export function trashItemRows(data: { pages: readonly TrashPage[] } | undefined): TrashRow[] {
  const seen = new Set<string>();
  const rows: TrashRow[] = [];
  const add = (row: TrashRow) => {
    const key = trashRowKey(row);
    if (seen.has(key)) return;
    seen.add(key);
    rows.push(row);
  };
  for (const page of data?.pages ?? []) {
    for (const folder of page.folders) add({ kind: "folder", folder });
    for (const file of page.files) add({ kind: "file", file });
  }
  return rows;
}

export function trashRowKey(row: TrashRow): string {
  return row.kind === "folder" ? `folder:${row.folder.id}` : `file:${row.file.id}`;
}
