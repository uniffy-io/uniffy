import React from "react";
import { router } from "expo-router";
import { FolderSimple, PencilSimple } from "phosphor-react-native";
import { ActionSheet } from "@shared/components/ActionSheet";
import type { ActionItem } from "@shared/components/ActionSheet";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { IconTile } from "@shared/components/IconTile";
import { bookmarkItem, referenceLinkItem } from "@shared/components/menuItems";
import { NamePromptSheet } from "@shared/components/NamePromptSheet";
import { confirmDestructive } from "@shared/lib/confirmDestructive";
import { fileExtension } from "@shared/lib/fileExtension";
import { useAuth } from "@core/providers/AuthContext";
import { useIsBookmarked, useToggleBookmark } from "@features/bookmarks/useBookmarks";
import { FileThumb } from "@features/files/components/FileThumb";
import { MoveItemsSheet } from "@features/files/components/MoveItemsSheet";
import { useFileDownload } from "@features/files/useFileDownload";
import {
  useDeleteFile,
  useDeleteFolder,
  useMoveItems,
  useUpdateFile,
  useUpdateFolder,
} from "@features/files/useFileMutations";
import type { useFolderTree } from "@features/files/useFiles";
import { useSheetTarget } from "@shared/hooks/useSheetTarget";
import { alertFailure } from "@shared/lib/alertFailure";

export type FileSheetItem = {
  id: string;
  name: string;
  isFolder: boolean;
  ext?: string;
  mimeType?: string;
};

/**
 * Everything one file or folder of a list can do. Renaming and moving start from the action sheet
 * and end there, so a second action on the same item needs no search for its row.
 */
export function FileItemSheets({
  sheet,
  tree,
  currentFolderId,
}: {
  sheet: ReturnType<typeof useSheetTarget<FileSheetItem>>;
  tree: ReturnType<typeof useFolderTree>;
  currentFolderId?: string | null;
}) {
  const { organizationId } = useAuth();
  const item = sheet.target;
  const rename = useSheetTarget<FileSheetItem>();
  const move = useSheetTarget<FileSheetItem>();
  const updateFile = useUpdateFile();
  const updateFolder = useUpdateFolder();
  const moveItems = useMoveItems();
  const deleteFile = useDeleteFile();
  const deleteFolder = useDeleteFolder();
  const download = useFileDownload();
  const toggleBookmark = useToggleBookmark();
  const urn = item ? `urn:uniffy:content:${item.isFolder ? "FOLDER" : "FILE"}:${item.id}` : "";
  const bookmarked = useIsBookmarked(urn).data ?? false;

  const finishRename = (renamed: FileSheetItem) => {
    rename.close();
    sheet.open(renamed);
  };

  const submitRename = (name: string) => {
    const target = rename.target;
    if (!target || !name) return;
    const options = {
      onSuccess: () => finishRename({ ...target, name }),
      onError: alertFailure("Could not rename", "The item kept its name."),
    };
    if (target.isFolder) updateFolder.mutate({ folderId: target.id, name }, options);
    else updateFile.mutate({ fileId: target.id, filename: name }, options);
  };

  const finishMove = () => {
    if (move.target) sheet.open(move.target);
    move.close();
  };

  const submitMove = (targetFolderId: string | undefined) => {
    const target = move.target;
    if (!target) return;
    moveItems.mutate(
      {
        fileIds: target.isFolder ? [] : [target.id],
        folderIds: target.isFolder ? [target.id] : [],
        targetFolderId,
      },
      { onSuccess: finishMove },
    );
  };

  const confirmDelete = (target: FileSheetItem) =>
    confirmDestructive({
      title: target.isFolder ? "Delete folder" : "Delete file",
      message: target.isFolder
        ? `"${target.name}" and everything in it will move to trash.`
        : `"${target.name}" will move to trash.`,
      onConfirm: () =>
        target.isFolder ? deleteFolder.mutate(target.id) : deleteFile.mutate(target.id),
    });

  const fileActions: ActionItem[] =
    item && !item.isFolder
      ? [
          {
            icon: HEADER_ICONS.open,
            label: "Open",
            onPress: () => router.push(`/files/${item.id}` as any),
          },
          {
            icon: HEADER_ICONS.download,
            label: "Download",
            keepOpen: true,
            disabled: download.isBusy(item.id),
            onPress: () => void download.saveToDevice(item.id, item.name, item.mimeType),
          },
          {
            icon: HEADER_ICONS.sendCopy,
            label: "Send a copy",
            keepOpen: true,
            disabled: download.isBusy(item.id),
            onPress: () => void download.saveOrShare(item.id, item.name, item.mimeType),
          },
        ]
      : [];

  const actions: ActionItem[] = item
    ? [
        ...fileActions,
        { ...bookmarkItem(bookmarked, () => toggleBookmark.mutate(urn)), keepOpen: true },
        { ...referenceLinkItem(urn), keepOpen: true },
        { icon: HEADER_ICONS.rename, label: "Rename", onPress: () => rename.open(item) },
        { icon: HEADER_ICONS.move, label: "Move to folder", onPress: () => move.open(item) },
        {
          icon: HEADER_ICONS.trash,
          label: "Delete",
          isDanger: true,
          onPress: () => confirmDelete(item),
        },
      ]
    : [];

  return (
    <>
      <ActionSheet
        visible={sheet.visible}
        onClose={sheet.close}
        title={item?.name ?? ""}
        leading={
          item ? (
            item.isFolder ? (
              <IconTile icon={FolderSimple} />
            ) : (
              <FileThumb
                fileId={item.id}
                organizationId={organizationId}
                ext={item.ext ?? ""}
                mimeType={item.mimeType}
              />
            )
          ) : undefined
        }
        actions={actions}
      />

      <NamePromptSheet
        visible={rename.visible}
        title={rename.target?.isFolder ? "Rename folder" : "Rename file"}
        cta="Rename"
        icon={PencilSimple}
        initialName={rename.target?.name}
        lockedSuffix={
          rename.target && !rename.target.isFolder ? fileExtension(rename.target.name) : ""
        }
        pending={updateFile.isPending || updateFolder.isPending}
        onClose={() => rename.target && finishRename(rename.target)}
        onSubmit={submitRename}
      />

      <MoveItemsSheet
        visible={move.visible}
        onClose={finishMove}
        what={move.target?.name ?? ""}
        tree={tree}
        excludeIds={new Set(move.target?.isFolder ? [move.target.id] : [])}
        currentFolderId={currentFolderId}
        busy={moveItems.isPending}
        onPick={submitMove}
      />
    </>
  );
}
