import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@core/providers/AuthContext";
import { filesApi } from "@features/files/filesApi";
import { fileToPlain, treeToFolders, formatSize } from "@features/files/fileSerializer";
import type { SerializedFile, FolderNode } from "@features/files/fileSerializer";
import {
  firstPageOnly,
  folderFilesOptions,
  type FilesScope,
  type FilesSortKey,
  type SortDir,
} from "@features/files/folderFiles";
import { fileSearchOptions } from "@features/files/fileSearch";
import { trashItemsOptions } from "@features/files/trashItems";

export type FileListItem = SerializedFile;

export function useFile(fileId: string | undefined) {
  const { organizationId } = useAuth();

  return useQuery({
    queryKey: ["file", organizationId, fileId],
    queryFn: async () => {
      const response = await filesApi.getFile({
        fileId: fileId!,
        organizationId: organizationId!,
      });
      if (!response.file) throw new Error("File not found");
      return fileToPlain(response.file);
    },
    enabled: !!organizationId && !!fileId,
  });
}

export function useFolderTree(personalOnly = false) {
  const { organizationId } = useAuth();

  return useQuery<FolderNode[]>({
    queryKey: ["files-tree", organizationId, personalOnly],
    queryFn: async ({ signal }) => {
      const response = await filesApi.getFilesTree(
        { organizationId: organizationId!, personalOnly },
        { signal },
      );
      return treeToFolders(response.nodes);
    },
    enabled: !!organizationId,
  });
}

export function useFolderFiles(
  folderId: string | null,
  scope: FilesScope,
  sortKey: FilesSortKey,
  sortDir: SortDir,
) {
  const { organizationId, user } = useAuth();
  const queryClient = useQueryClient();
  const options = folderFilesOptions({
    organizationId,
    userId: user?.id ?? null,
    folderId,
    scope,
    sortKey,
    sortDir,
  });
  const query = useInfiniteQuery(options);
  // A pull to refresh happens at the top of the list, so one fresh page is all it needs.
  const refreshFromTop = () => {
    queryClient.setQueryData(options.queryKey, firstPageOnly);
    return query.refetch();
  };
  return { query, refreshFromTop };
}

export function useFileSearch(folderId: string | null, scope: FilesScope, term: string) {
  const { organizationId } = useAuth();
  return useInfiniteQuery(fileSearchOptions({ organizationId, folderId, scope, term }));
}

export interface StorageUsage {
  usedBytes: number;
  used: string;
  quotaBytes?: number;
  quota?: string;
  usagePercent: number;
}

export function useStorageUsage() {
  const { organizationId } = useAuth();

  return useQuery<StorageUsage>({
    queryKey: ["storage-usage", organizationId],
    queryFn: async () => {
      const response = await filesApi.getStorageUsage({ organizationId: organizationId! });
      const usage = response.usage;
      const usedBytes = Number(usage?.usedBytes ?? 0n);
      const quotaBytes =
        usage?.effectiveQuotaBytes !== undefined ? Number(usage.effectiveQuotaBytes) : undefined;
      return {
        usedBytes,
        used: formatSize(usedBytes),
        quotaBytes,
        quota: quotaBytes !== undefined ? formatSize(quotaBytes) : undefined,
        usagePercent: usage?.usagePercent ?? 0,
      };
    },
    enabled: !!organizationId,
    staleTime: 60_000,
  });
}

export function useFilesTrash() {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();
  const options = trashItemsOptions(organizationId);
  const query = useInfiniteQuery(options);
  const refreshFromTop = () => {
    queryClient.setQueryData(options.queryKey, firstPageOnly);
    return query.refetch();
  };
  return { query, refreshFromTop };
}

export interface FileVersionInfo {
  id: string;
  versionNumber: number;
  size: string;
  createdAt: string;
}

export function useFileVersions(fileId: string | undefined, enabled: boolean) {
  const { organizationId } = useAuth();

  return useQuery<FileVersionInfo[]>({
    queryKey: ["file-versions", organizationId, fileId],
    queryFn: async () => {
      const response = await filesApi.listFileVersions({
        fileId: fileId!,
        organizationId: organizationId!,
      });
      return response.versions.map((v) => ({
        id: v.id,
        versionNumber: v.versionNumber,
        size: formatSize(Number(v.sizeBytes)),
        createdAt: new Date(
          Number(v.createdAt?.seconds ?? 0n) * 1000 + Math.floor((v.createdAt?.nanos ?? 0) / 1e6),
        ).toISOString(),
      }));
    },
    enabled: enabled && !!organizationId && !!fileId,
  });
}
