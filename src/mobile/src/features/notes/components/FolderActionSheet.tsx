import React from "react";
import { FolderSimple } from "phosphor-react-native";
import { ActionSheet } from "@shared/components/ActionSheet";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { bookmarkItem, referenceLinkItem } from "@shared/components/menuItems";
import { NamePromptSheet } from "@shared/components/NamePromptSheet";
import { alertFailure } from "@shared/lib/alertFailure";
import { confirmDestructive } from "@shared/lib/confirmDestructive";
import { useIsBookmarked, useToggleBookmark } from "@features/bookmarks/useBookmarks";
import { useDeleteNote, useUpdateNote } from "@features/notes/useNoteMutations";
import { placementOf } from "@features/notes/noteTree";
import type { NotePlacement } from "@features/notes/noteTree";
import { useSheetTarget } from "@shared/hooks/useSheetTarget";

export type FolderTarget = NotePlacement & {
  title: string;
  hasChildren: boolean;
};

export function FolderActionSheet({
  target,
  visible,
  onClose,
  onMove,
  onShare,
}: {
  target: FolderTarget | null;
  visible: boolean;
  onClose: () => void;
  onMove: (target: FolderTarget) => void;
  onShare: (folderId: string) => void;
}) {
  const updateNote = useUpdateNote();
  const deleteNote = useDeleteNote();
  const rename = useSheetTarget<FolderTarget>();

  const urn = target ? `urn:uniffy:content:NOTE:${target.id}` : "";
  const bookmarked = useIsBookmarked(urn).data ?? false;
  const toggleBookmark = useToggleBookmark();

  const confirmDelete = (folder: FolderTarget) =>
    confirmDestructive({
      title: "Delete folder",
      message: folder.hasChildren
        ? `"${folder.title}" and everything inside it will move to trash.`
        : `"${folder.title}" will move to trash.`,
      onConfirm: () => deleteNote.mutate(placementOf(folder)),
    });

  return (
    <>
      <ActionSheet
        visible={visible}
        onClose={onClose}
        title={target?.title || "Untitled"}
        icon={FolderSimple}
        actions={[
          {
            ...bookmarkItem(bookmarked, () => {
              if (urn) toggleBookmark.mutate(urn);
            }),
            keepOpen: true,
          },
          {
            icon: HEADER_ICONS.share,
            label: "Share",
            onPress: () => target && onShare(target.id),
          },
          { ...referenceLinkItem(urn), keepOpen: true },
          {
            icon: HEADER_ICONS.rename,
            label: "Rename",
            onPress: () => target && rename.open(target),
          },
          {
            icon: HEADER_ICONS.move,
            label: "Move to folder",
            onPress: () => target && onMove(target),
          },
          {
            icon: HEADER_ICONS.trash,
            label: "Delete",
            isDanger: true,
            onPress: () => target && confirmDelete(target),
          },
        ]}
      />

      <NamePromptSheet
        visible={rename.visible}
        title="Rename folder"
        cta="Rename"
        placeholder="Folder name"
        icon={FolderSimple}
        initialName={rename.target?.title}
        pending={updateNote.isPending}
        onClose={rename.close}
        onSubmit={(title) => {
          if (!rename.target) return;
          updateNote.mutate(
            { noteId: rename.target.id, title },
            {
              onSuccess: rename.close,
              onError: alertFailure("Could not rename", "The folder kept its name."),
            },
          );
        }}
      />
    </>
  );
}
