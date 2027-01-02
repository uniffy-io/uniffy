import React, { useMemo } from "react";
import { FolderSimple } from "phosphor-react-native";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { IconTile } from "@shared/components/IconTile";
import { usePullRefresh } from "@shared/hooks/usePullRefresh";
import { confirmDestructive } from "@shared/lib/confirmDestructive";
import { FileThumb } from "@features/files/components/FileThumb";
import { TrashScreen } from "@shared/components/TrashScreen";
import type { TrashEntry } from "@shared/components/TrashScreen";
import { readState } from "@shared/lib/failedRead";
import { trashItemRows, trashRowKey, type TrashRow } from "@features/files/trashItems";
import { itemCount } from "@features/files/fileSerializer";
import { deleteFolderQuestion } from "@features/files/trashedFolder";
import { useFilesTrash } from "@features/files/useFiles";
import {
  useBulkDelete,
  useCheckTrashedFolder,
  useEmptyTrash,
  useRestoreFile,
  useRestoreFolder,
} from "@features/files/useFileMutations";

export function FilesTrashScreen() {
  const { query: trash, refreshFromTop } = useFilesTrash();
  const restoreFile = useRestoreFile();
  const restoreFolder = useRestoreFolder();
  const bulkDelete = useBulkDelete();
  const emptyTrash = useEmptyTrash();
  const checkFolder = useCheckTrashedFolder();
  const rows = useMemo(() => trashItemRows(trash.data), [trash.data]);

  const deleteFileForGood = (id: string, name: string) =>
    confirmDestructive({
      title: "Delete file for good",
      message: `"${name}" cannot be restored after this.`,
      confirmLabel: "Delete for good",
      onConfirm: () => bulkDelete.mutate({ fileIds: [id], folderIds: [], permanent: true }),
    });

  const deleteFolderForGood = (id: string, name: string) =>
    checkFolder.mutate(id, {
      onSuccess: (kept) =>
        confirmDestructive({
          title: "Delete folder for good",
          message: deleteFolderQuestion(name, kept),
          confirmLabel: "Delete for good",
          onConfirm: () => bulkDelete.mutate({ fileIds: [], folderIds: [id], permanent: true }),
          instead:
            kept.count > 0
              ? { label: "Restore", onPress: () => restoreFolder.mutate(id) }
              : undefined,
        }),
    });

  const toEntry = (row: TrashRow): TrashEntry => {
    const key = trashRowKey(row);
    if (row.kind === "folder") {
      const { id, name, itemCount: count, size, deletedAt } = row.folder;
      return {
        key,
        title: name,
        leading: <IconTile icon={FolderSimple} />,
        // The count leaves out what was not deleted, so 0 does not mean empty.
        detail: count > 0 ? `${itemCount(count)}, ${size}` : undefined,
        deletedAt,
        actions: [
          { icon: HEADER_ICONS.restore, label: "Restore", onPress: () => restoreFolder.mutate(id) },
          {
            icon: HEADER_ICONS.trash,
            label: "Delete for good",
            isDanger: true,
            onPress: () => deleteFolderForGood(id, name),
          },
        ],
      };
    }
    const { id, name, ext, size, deletedAt } = row.file;
    return {
      key,
      title: name,
      leading: <FileThumb fileId={id} ext={ext} />,
      detail: size,
      deletedAt,
      actions: [
        { icon: HEADER_ICONS.restore, label: "Restore", onPress: () => restoreFile.mutate(id) },
        {
          icon: HEADER_ICONS.trash,
          label: "Delete for good",
          isDanger: true,
          onPress: () => deleteFileForGood(id, name),
        },
      ],
    };
  };

  const refresh = usePullRefresh(refreshFromTop);

  return (
    <TrashScreen
      entries={rows.map(toEntry)}
      state={readState(trash)}
      onRetry={() => void trash.refetch()}
      emptyText="Deleted files and folders show up here."
      everything="Everything in the trash"
      onEmptyTrash={() => emptyTrash.mutate()}
      emptying={emptyTrash.isPending}
      hasMore={trash.hasNextPage}
      onLoadMore={() => {
        if (trash.hasNextPage && !trash.isFetchingNextPage) void trash.fetchNextPage();
      }}
      loadingMore={trash.isFetchingNextPage}
      // A failed later page needs its own retry: the list end already fired.
      loadMoreFailed={trash.isFetchNextPageError}
      onRetryMore={() => void trash.fetchNextPage()}
      {...refresh}
    />
  );
}
