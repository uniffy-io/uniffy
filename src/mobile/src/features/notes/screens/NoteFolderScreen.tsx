import React, { useState, useMemo, useCallback } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  FlatList,
  Platform,
  ActivityIndicator,
  RefreshControl,
} from "react-native";
import { Plus, CaretRight } from "phosphor-react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DomainHeader } from "@shared/components/DomainHeader";
import { ActionSheet } from "@shared/components/ActionSheet";
import { ShareSheet } from "@shared/permissions/ShareSheet";
import { AccessMode, ContentType } from "@uniffy/proto/common/v1/common_pb";
import { useIsBookmarked, useToggleBookmark } from "@features/bookmarks/useBookmarks";
import { useTheme } from "@shared/hooks/useTheme";
import { BOTTOM_NAV_HEIGHT } from "@theme/theme";
import { FONT } from "@theme/typography";
import { useDeleteNote } from "@features/notes/useNoteMutations";
import {
  breadcrumbHref,
  useNoteBreadcrumb,
  useNoteFolderChildren,
} from "@features/notes/useNotesTree";
import { useNote } from "@features/notes/useNotes";
import {
  flattenTreePages,
  folderSummary,
  mergeNoteStreams,
  placementOf,
} from "@features/notes/noteTree";
import type { NotePlacement, TreeNode } from "@features/notes/noteTree";
import { FolderRow, NoteRow } from "@features/notes/components/NoteTreeRows";
import { MoveNoteSheet } from "@features/notes/components/MoveNoteSheet";
import type { MoveTarget } from "@features/notes/components/MoveNoteSheet";
import { CreateNoteSheet } from "@features/notes/components/CreateNoteSheet";
import { FolderActionSheet } from "@features/notes/components/FolderActionSheet";
import type { FolderTarget } from "@features/notes/components/FolderActionSheet";
import {
  DraggableNote,
  FolderDropTarget,
  NoteDragProvider,
  toDragNote,
  useNoteDragList,
} from "@features/notes/components/NoteDrag";

type ListItem = { kind: "folder"; node: TreeNode } | { kind: "note"; node: TreeNode };

type SheetNote = NotePlacement & {
  title: string;
  isCanvas: boolean;
};

export function NotesFolderScreen() {
  return (
    <NoteDragProvider>
      <NotesFolderBody />
    </NoteDragProvider>
  );
}

function NotesFolderBody() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const T = useTheme();
  const insets = useSafeAreaInsets();
  const bottomPad =
    Platform.OS === "web" ? BOTTOM_NAV_HEIGHT + 34 : BOTTOM_NAV_HEIGHT + insets.bottom;
  const folderQuery = useNote(id);
  const childrenQuery = useNoteFolderChildren(id);
  const deleteNote = useDeleteNote();
  const { setListRef, onListScroll } = useNoteDragList();
  const [sheetNote, setSheetNote] = useState<SheetNote | null>(null);
  const [folderTarget, setFolderTarget] = useState<FolderTarget | null>(null);
  const [shareNoteId, setShareNoteId] = useState<string | null>(null);
  const [moveTarget, setMoveTarget] = useState<MoveTarget | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const breadcrumb = useNoteBreadcrumb(id);

  const sheetUrn = sheetNote ? `urn:uniffy:content:NOTE:${sheetNote.id}` : "";
  const sheetBookmarked = useIsBookmarked(sheetUrn).data ?? false;
  const toggleBookmark = useToggleBookmark();

  const folder = folderQuery.data;
  const folderTitle = folder ? folder.title || "Untitled Folder" : "Folder";
  const folderAccessMode = (folder?.accessMode ?? AccessMode.OWNER_ONLY) as AccessMode;

  // Folders first, then notes by title, in the order the server pages them. Every child shows
  // here, whichever section it sits in.
  const { data: childPages, hasNextPage } = childrenQuery;
  const items = useMemo(() => {
    const { items: nodes } = mergeNoteStreams(
      [{ items: flattenTreePages(childPages?.pages), hasMore: hasNextPage }],
      "tree",
    );
    return nodes.map((node): ListItem => ({
      kind: node.type === "folder" ? "folder" : "note",
      node,
    }));
  }, [childPages, hasNextPage]);
  const counts = childPages?.pages[0]?.counts;
  const summary = counts ? folderSummary(counts.total, counts.folders, counts.capped) : null;

  const renderItem = useCallback(
    ({ item }: { item: ListItem }) => {
      if (item.kind === "folder") {
        const openFolderSheet = () =>
          setFolderTarget({
            ...placementOf(item.node),
            title: item.node.title,
            hasChildren: item.node.hasChildren,
          });
        return (
          <DraggableNote note={toDragNote(item.node)}>
            <FolderDropTarget
              folder={{
                id: item.node.id,
                accessMode: item.node.accessMode,
                parentId: item.node.parentId ?? null,
              }}
            >
              {(active) => (
                <FolderRow
                  node={item.node}
                  T={T}
                  highlighted={active}
                  onPress={() => router.push(`/notes/folder/${item.node.id}` as any)}
                  onDots={openFolderSheet}
                />
              )}
            </FolderDropTarget>
          </DraggableNote>
        );
      }
      const open = () =>
        setSheetNote({
          ...placementOf(item.node),
          title: item.node.title,
          isCanvas: item.node.isCanvas,
        });
      return (
        <DraggableNote note={toDragNote(item.node)}>
          <NoteRow
            node={item.node}
            T={T}
            onPress={() => router.push(`/notes/${item.node.id}` as any)}
            onDots={open}
          />
        </DraggableNote>
      );
    },
    [T],
  );

  return (
    <View style={[styles.container, { backgroundColor: T.pageBg }]}>
      <DomainHeader
        title={folderTitle}
        color={T.accent}
        icon="notes"
        onBack={() => router.back()}
        rightActions={
          <TouchableOpacity
            onPress={() => setCreateOpen(true)}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <Plus size={21} color={T.accent} weight="bold" />
          </TouchableOpacity>
        }
      />

      {breadcrumb.length > 0 && (
        <View style={[styles.breadcrumbRow, { borderBottomColor: T.border }]}>
          {breadcrumb.map((crumb, i) => (
            <React.Fragment key={crumb.id}>
              {i > 0 && <CaretRight size={11} color={T.textDim} weight="bold" />}
              <TouchableOpacity
                onPress={() => router.push(breadcrumbHref(crumb) as any)}
                activeOpacity={0.7}
              >
                <Text style={[styles.breadcrumb, { color: T.textDim }]} numberOfLines={1}>
                  {crumb.title}
                </Text>
              </TouchableOpacity>
            </React.Fragment>
          ))}
        </View>
      )}

      {summary ? (
        <Text style={[styles.summary, { color: T.textDim }]} accessibilityRole="summary">
          {summary}
        </Text>
      ) : null}

      {childrenQuery.isPending ? (
        <View style={styles.loadingWrap}>
          <ActivityIndicator size="large" color={T.accent} />
        </View>
      ) : (
        <FlatList
          ref={setListRef}
          onScroll={onListScroll}
          scrollEventThrottle={16}
          data={items}
          renderItem={renderItem}
          keyExtractor={(item) => `${item.kind}-${item.node.id}`}
          ListEmptyComponent={
            <View style={styles.emptyWrap}>
              <Text style={[styles.emptyText, { color: T.textDim }]}>This folder is empty</Text>
              <TouchableOpacity
                style={[styles.emptyCta, { backgroundColor: T.accent }]}
                onPress={() => setCreateOpen(true)}
                activeOpacity={0.8}
              >
                <Text style={styles.emptyCtaText}>Create note here</Text>
              </TouchableOpacity>
            </View>
          }
          showsVerticalScrollIndicator={false}
          contentContainerStyle={[
            items.length === 0 ? styles.emptyContent : styles.listContent,
            { paddingBottom: bottomPad },
          ]}
          onEndReached={() => {
            if (childrenQuery.hasNextPage && !childrenQuery.isFetchingNextPage) {
              void childrenQuery.fetchNextPage();
            }
          }}
          onEndReachedThreshold={0.5}
          ListFooterComponent={
            childrenQuery.isFetchingNextPage ? (
              <ActivityIndicator style={styles.footer} color={T.accent} />
            ) : null
          }
          refreshControl={
            <RefreshControl
              refreshing={
                childrenQuery.isFetching &&
                !childrenQuery.isPending &&
                !childrenQuery.isFetchingNextPage
              }
              onRefresh={() => {
                void childrenQuery.refetch();
                void folderQuery.refetch();
              }}
              tintColor={T.accent}
              colors={[T.accent]}
            />
          }
        />
      )}

      <ActionSheet
        visible={!!sheetNote}
        onClose={() => setSheetNote(null)}
        title={sheetNote?.title ?? ""}
        icon="notes"
        iconColor={T.accent}
        actions={[
          ...(sheetNote?.isCanvas
            ? []
            : [
                {
                  icon: "edit-2",
                  label: "Edit note",
                  onPress: () => {
                    const noteId = sheetNote?.id;
                    setSheetNote(null);
                    router.push(`/notes/edit?noteId=${noteId}` as any);
                  },
                },
              ]),
          {
            icon: "share-2",
            label: "Share with team",
            onPress: () => setShareNoteId(sheetNote?.id ?? null),
          },
          {
            icon: "folder",
            label: "Move to...",
            onPress: () => {
              if (sheetNote) {
                setMoveTarget({ note: placementOf(sheetNote), noteTitle: sheetNote.title });
              }
              setSheetNote(null);
            },
          },
          {
            icon: "star",
            label: sheetBookmarked ? "Remove from favorites" : "Add to favorites",
            onPress: () => {
              if (sheetUrn) toggleBookmark.mutate(sheetUrn);
              setSheetNote(null);
            },
          },
          {
            icon: "trash-2",
            label: "Delete note",
            isDanger: true,
            onPress: () => {
              if (sheetNote) {
                deleteNote.mutate(placementOf(sheetNote));
                setSheetNote(null);
              }
            },
          },
        ]}
      />

      <ShareSheet
        visible={!!shareNoteId}
        onClose={() => setShareNoteId(null)}
        contentType={ContentType.NOTE}
        contentId={shareNoteId ?? ""}
        color={T.accent}
      />

      <FolderActionSheet
        target={folderTarget}
        onClose={() => setFolderTarget(null)}
        onMove={(target) => setMoveTarget({ note: placementOf(target), noteTitle: target.title })}
        onShare={setShareNoteId}
      />

      <MoveNoteSheet target={moveTarget} onClose={() => setMoveTarget(null)} />

      <CreateNoteSheet
        visible={createOpen}
        onClose={() => setCreateOpen(false)}
        parentId={id}
        accessMode={folderAccessMode}
        lockSpace
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  breadcrumbRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexWrap: "wrap",
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  breadcrumb: { fontSize: 12, fontFamily: FONT.medium },
  summary: { fontSize: 12, fontFamily: FONT.regular, paddingHorizontal: 16, paddingTop: 10 },
  footer: { paddingVertical: 16 },
  listContent: { paddingBottom: 24 },
  emptyContent: { flex: 1 },
  emptyWrap: { paddingTop: 60, alignItems: "center", gap: 16 },
  emptyText: { fontSize: 14, fontFamily: FONT.regular },
  emptyCta: {
    paddingHorizontal: 24,
    paddingVertical: 11,
    borderRadius: 10,
  },
  emptyCtaText: { fontSize: 14, fontFamily: FONT.semibold, color: "#fff" },
  loadingWrap: { flex: 1, alignItems: "center", justifyContent: "center", paddingTop: 60 },
});
