import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@core/providers/AuthContext";
import { filesApi } from "@shared/files/filesApi";
import { keptFilesIn } from "@features/files/trashedFolder";
import { alertFailure } from "@shared/lib/alertFailure";

/** Deleting and restoring move items between the lists and the trash. */
function useTrashInvalidation() {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: ["files"] });
    queryClient.invalidateQueries({ queryKey: ["files-tree"] });
    queryClient.invalidateQueries({ queryKey: ["files-trash"] });
  };
}

export function useDeleteFile() {
  const { organizationId } = useAuth();
  const invalidate = useTrashInvalidation();

  return useMutation({
    mutationFn: (fileId: string) =>
      filesApi.deleteFile({
        fileId,
        organizationId: organizationId!,
      }),
    onSuccess: invalidate,
    onError: alertFailure("Could not delete", "The file is still there."),
  });
}

export function useRestoreFile() {
  const { organizationId } = useAuth();
  const invalidate = useTrashInvalidation();

  return useMutation({
    mutationFn: (fileId: string) =>
      filesApi.restoreFile({
        fileId,
        organizationId: organizationId!,
      }),
    onSuccess: invalidate,
    onError: alertFailure("Could not restore", "The file is still in the trash."),
  });
}

export function useCreateFolder() {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (args: { name: string; parentId?: string }) =>
      filesApi.createFolder({
        organizationId: organizationId!,
        name: args.name,
        parentId: args.parentId,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["files"] });
      queryClient.invalidateQueries({ queryKey: ["files-tree"] });
    },
    onError: alertFailure("Could not create folder", "The folder was not made."),
  });
}

export function useDeleteFolder() {
  const { organizationId } = useAuth();
  const invalidate = useTrashInvalidation();

  return useMutation({
    mutationFn: (folderId: string) =>
      filesApi.deleteFolder({
        folderId,
        organizationId: organizationId!,
        recursive: true,
      }),
    onSuccess: invalidate,
    onError: alertFailure("Could not delete", "The folder is still there."),
  });
}

export function useUpdateFile() {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (args: {
      fileId: string;
      filename?: string;
      description?: string;
      // Replacement tag id set. Empty array clears all manual tags; undefined
      // leaves them untouched (mirrors the proto FileTagIds wrapper contract).
      tagIds?: string[];
    }) =>
      filesApi.updateFile({
        fileId: args.fileId,
        organizationId: organizationId!,
        filename: args.filename,
        description: args.description,
        tagIds: args.tagIds !== undefined ? { ids: args.tagIds } : undefined,
      }),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ["files"] });
      queryClient.invalidateQueries({ queryKey: ["files-tree"] });
      queryClient.invalidateQueries({ queryKey: ["file", organizationId, variables.fileId] });
    },
  });
}

export function useUpdateFolder() {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (args: { folderId: string; name: string }) =>
      filesApi.updateFolder({
        folderId: args.folderId,
        organizationId: organizationId!,
        name: args.name,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["files"] });
      queryClient.invalidateQueries({ queryKey: ["files-tree"] });
    },
  });
}

export function useMoveItems() {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (args: { fileIds?: string[]; folderIds?: string[]; targetFolderId?: string }) =>
      filesApi.moveItems({
        organizationId: organizationId!,
        fileIds: args.fileIds ?? [],
        folderIds: args.folderIds ?? [],
        targetFolderId: args.targetFolderId,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["files"] });
      queryClient.invalidateQueries({ queryKey: ["files-tree"] });
    },
    onError: alertFailure("Could not move", "Everything is still where it was."),
  });
}

export function useRestoreFolder() {
  const { organizationId } = useAuth();
  const invalidate = useTrashInvalidation();

  return useMutation({
    mutationFn: (folderId: string) =>
      filesApi.restoreFolder({ folderId, organizationId: organizationId! }),
    onSuccess: invalidate,
    onError: alertFailure("Could not restore", "The folder is still in the trash."),
  });
}

export function useBulkDelete() {
  const { organizationId } = useAuth();
  const invalidate = useTrashInvalidation();

  return useMutation({
    // One by one, since the server has no call for many.
    mutationFn: async (args: { fileIds: string[]; folderIds: string[]; permanent?: boolean }) => {
      const shared = { organizationId: organizationId!, permanent: args.permanent ?? false };
      for (const folderId of args.folderIds)
        await filesApi.deleteFolder({ ...shared, folderId, recursive: true });
      for (const fileId of args.fileIds) await filesApi.deleteFile({ ...shared, fileId });
    },
    onSettled: invalidate,
    onError: alertFailure("Could not delete", "Not everything was deleted."),
  });
}

/** Looks into a trashed folder before the question whether to delete it for good. */
export function useCheckTrashedFolder() {
  const { organizationId } = useAuth();
  return useMutation({
    mutationFn: (folderId: string) => keptFilesIn(organizationId!, folderId),
    onError: alertFailure("Could not delete", "The folder is still in the trash."),
  });
}

export function useEmptyTrash() {
  const { organizationId } = useAuth();
  const invalidate = useTrashInvalidation();

  return useMutation({
    mutationFn: () => filesApi.emptyTrash({ organizationId: organizationId! }),
    onSuccess: invalidate,
    onError: alertFailure("Could not empty trash", "The items are still there."),
  });
}

export function useRestoreFileVersion() {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (args: { fileId: string; versionId: string }) =>
      filesApi.restoreFileVersion({
        fileId: args.fileId,
        organizationId: organizationId!,
        versionId: args.versionId,
      }),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ["files"] });
      queryClient.invalidateQueries({ queryKey: ["files-tree"] });
      queryClient.invalidateQueries({ queryKey: ["file", organizationId, variables.fileId] });
      queryClient.invalidateQueries({
        queryKey: ["file-versions", organizationId, variables.fileId],
      });
    },
    onError: alertFailure("Could not restore", "The file kept its current version."),
  });
}
