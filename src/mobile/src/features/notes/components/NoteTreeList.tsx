import React, { useCallback } from "react";
import { StyleSheet, useWindowDimensions } from "react-native";
import { router } from "expo-router";
import { ActionSheet } from "@shared/components/ActionSheet";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { bookmarkItem, referenceLinkItem } from "@shared/components/menuItems";
import { NextPage } from "@shared/components/NextPage";
import { ScreenList } from "@shared/components/ScreenList";
import { confirmDestructive } from "@shared/lib/confirmDestructive";
import { ShareSheet } from "@shared/permissions/ShareSheet";
import { useIsBookmarked, useToggleBookmark } from "@features/bookmarks/useBookmarks";
import { FolderActionSheet } from "@features/notes/components/FolderActionSheet";
import type { FolderTarget } from "@features/notes/components/FolderActionSheet";
import { MoveNoteSheet } from "@features/notes/components/MoveNoteSheet";
import type { MoveTarget } from "@features/notes/components/MoveNoteSheet";
import {
  DraggableNote,
  FolderDropTarget,
  NoteDragProvider,
  toDragNote,
  useNoteDragList,
} from "@features/notes/components/NoteDrag";
import { NoteTreeCard, NoteTreeRow } from "@features/notes/components/NoteTreeRows";
import { placementOf } from "@features/notes/noteTree";
import type { NotePlacement, TreeNode } from "@features/notes/noteTree";
import { useDeleteNote } from "@features/notes/useNoteMutations";
import { useSheetTarget } from "@shared/hooks/useSheetTarget";
import { ContentType } from "@uniffy/proto/common/v1/common_pb";
import { GUTTER, SPACE } from "@theme/tokens";
import { FileText } from "phosphor-react-native";

type SheetNote = NotePlacement & { title: string; isCanvas: boolean };

type NoteTreeListProps = {
  nodes: TreeNode[];
  gridMode: boolean;
  state: "loading" | "error" | "ready";
  onRetry: () => void;
  /** Replaces the default error, for a folder that can be gone for good. */
  error?: React.ReactNode;
  empty: React.ReactNode;
  controlRow?: React.ReactNode;
  /** First line of the list. */
  summary?: React.ReactElement | null;
  refreshing: boolean;
  onRefresh: () => void;
  onLoadMore: () => void;
  loadingMore: boolean;
};

/** Notes and folders of the root or of one folder, with everything a single one can do. */
export function NoteTreeList(props: NoteTreeListProps) {
  return (
    <NoteDragProvider>
      <NoteTreeListBody {...props} />
    </NoteDragProvider>
  );
}

function NoteTreeListBody({
  nodes,
  gridMode,
  state,
  onRetry,
  error,
  empty,
  controlRow,
  summary,
  refreshing,
  onRefresh,
  onLoadMore,
  loadingMore,
}: NoteTreeListProps) {
  const { width } = useWindowDimensions();
  const { setListRef, onListScroll } = useNoteDragList();
  const deleteNote = useDeleteNote();
  const toggleBookmark = useToggleBookmark();
  const noteSheet = useSheetTarget<SheetNote>();
  const folderSheet = useSheetTarget<FolderTarget>();
  const moveSheet = useSheetTarget<MoveTarget>();
  const shareSheet = useSheetTarget<string>();

  const note = noteSheet.target;
  const urn = note ? `urn:uniffy:content:NOTE:${note.id}` : "";
  const bookmarked = useIsBookmarked(urn).data ?? false;

  const openNote = noteSheet.open;
  const openFolder = folderSheet.open;
  // The last card of an odd number stays as wide as the others.
  const cardWidth = (width - GUTTER * 2 - SPACE.md) / 2;

  const renderItem = useCallback(
    ({ item }: { item: TreeNode }) => {
      const Item = gridMode ? NoteTreeCard : NoteTreeRow;
      const cell = gridMode ? { width: cardWidth } : undefined;
      const fill = gridMode ? styles.fill : undefined;
      if (item.type === "folder") {
        return (
          <DraggableNote note={toDragNote(item)} style={cell}>
            <FolderDropTarget
              folder={{ id: item.id, accessMode: item.accessMode, parentId: item.parentId ?? null }}
              style={fill}
            >
              {(active) => (
                <Item
                  node={item}
                  highlighted={active}
                  onPress={() => router.push(`/notes/folder/${item.id}` as any)}
                  onMore={() =>
                    openFolder({
                      ...placementOf(item),
                      title: item.title,
                      hasChildren: item.hasChildren,
                    })
                  }
                />
              )}
            </FolderDropTarget>
          </DraggableNote>
        );
      }
      return (
        <DraggableNote note={toDragNote(item)} style={cell}>
          <Item
            node={item}
            onPress={() => router.push(`/notes/${item.id}` as any)}
            onMore={() =>
              openNote({ ...placementOf(item), title: item.title, isCanvas: item.isCanvas })
            }
          />
        </DraggableNote>
      );
    },
    [gridMode, cardWidth, openFolder, openNote],
  );

  return (
    <>
      <ScreenList
        // The number of columns cannot change on a live list, so the mode is keyed in.
        key={gridMode ? "grid" : "list"}
        ref={setListRef}
        onScroll={onListScroll}
        data={nodes}
        renderItem={renderItem}
        keyExtractor={(node) => node.id}
        numColumns={gridMode ? 2 : 1}
        columnWrapperStyle={gridMode ? styles.columns : undefined}
        controlRow={controlRow}
        ListHeaderComponent={summary}
        state={state}
        onRetry={onRetry}
        error={error}
        empty={empty}
        refresh={{ refreshing, onRefresh }}
        onEndReached={onLoadMore}
        onEndReachedThreshold={0.5}
        ListFooterComponent={<NextPage loading={loadingMore} />}
      />

      <ActionSheet
        visible={noteSheet.visible}
        onClose={noteSheet.close}
        title={note?.title || "Untitled"}
        icon={FileText}
        actions={
          note
            ? [
                ...(note.isCanvas
                  ? []
                  : [
                      {
                        icon: HEADER_ICONS.edit,
                        label: "Edit",
                        onPress: () => router.push(`/notes/edit?noteId=${note.id}` as any),
                      },
                    ]),
                { ...bookmarkItem(bookmarked, () => toggleBookmark.mutate(urn)), keepOpen: true },
                {
                  icon: HEADER_ICONS.share,
                  label: "Share",
                  onPress: () => shareSheet.open(note.id),
                },
                { ...referenceLinkItem(urn), keepOpen: true },
                {
                  icon: HEADER_ICONS.move,
                  label: "Move to folder",
                  onPress: () => moveSheet.open({ note: placementOf(note), noteTitle: note.title }),
                },
                {
                  icon: HEADER_ICONS.trash,
                  label: "Delete",
                  isDanger: true,
                  onPress: () =>
                    confirmDestructive({
                      title: "Delete note",
                      message: `"${note.title || "Untitled"}" will move to trash.`,
                      onConfirm: () => deleteNote.mutate(placementOf(note)),
                    }),
                },
              ]
            : []
        }
      />

      <FolderActionSheet
        target={folderSheet.target}
        visible={folderSheet.visible}
        onClose={folderSheet.close}
        onMove={(folder) => moveSheet.open({ note: placementOf(folder), noteTitle: folder.title })}
        onShare={shareSheet.open}
      />

      <MoveNoteSheet
        target={moveSheet.target}
        visible={moveSheet.visible}
        onClose={moveSheet.close}
      />

      {shareSheet.target ? (
        <ShareSheet
          visible={shareSheet.visible}
          onClose={shareSheet.close}
          contentType={ContentType.NOTE}
          contentId={shareSheet.target}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  columns: { gap: SPACE.md, paddingHorizontal: GUTTER, paddingBottom: SPACE.md },
});
