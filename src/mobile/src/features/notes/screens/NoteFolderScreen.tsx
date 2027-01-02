import React, { useMemo, useState } from "react";
import { StyleSheet } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { FolderSimple } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { EmptyState } from "@shared/components/EmptyState";
import { NotOpened } from "@shared/components/ErrorState";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { AccessMode } from "@uniffy/proto/common/v1/common_pb";
import { CreateNoteSheet } from "@features/notes/components/CreateNoteSheet";
import { NoteTreeList } from "@features/notes/components/NoteTreeList";
import { flattenTreePages, folderSummary, mergeNoteStreams } from "@features/notes/noteTree";
import { useNotesView } from "@features/notes/notesView";
import {
  breadcrumbHref,
  useNoteBreadcrumb,
  useNoteFolderChildren,
} from "@features/notes/useNotesTree";
import { useNote } from "@features/notes/useNotes";
import { GUTTER, SPACE } from "@theme/tokens";

export function NotesFolderScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { gridMode, order, menu } = useNotesView("folder");
  const folderQuery = useNote(id);
  const childrenQuery = useNoteFolderChildren(id, order);
  const ancestors = useNoteBreadcrumb(id);
  const [createOpen, setCreateOpen] = useState(false);

  const folder = folderQuery.data;
  const folderAccessMode = (folder?.accessMode ?? AccessMode.OWNER_ONLY) as AccessMode;

  // In the order the server pages them. Every child shows here, whichever section it sits in.
  const { data: childPages, hasNextPage } = childrenQuery;
  const nodes = useMemo(
    () =>
      mergeNoteStreams(
        [{ items: flattenTreePages(childPages?.pages), hasMore: hasNextPage }],
        order,
      ).items,
    [childPages, hasNextPage, order],
  );
  const gone = folderQuery.isError && !folder && nodes.length === 0;
  const counts = childPages?.pages[0]?.counts;
  const summary = counts ? folderSummary(counts.total, counts.folders, counts.capped) : null;

  const refresh = () => {
    void childrenQuery.refetch();
    void folderQuery.refetch();
  };

  return (
    <Screen
      header={
        <ScreenHeader
          title={folder ? folder.title || "Untitled folder" : "Folder"}
          subtitle={ancestors[ancestors.length - 1]?.title}
          actions={
            gone
              ? []
              : [
                  {
                    key: "new",
                    label: "New note or folder",
                    icon: HEADER_ICONS.add,
                    onPress: () => setCreateOpen(true),
                  },
                ]
          }
          menu={[
            ...menu,
            {
              title: "Go to",
              items: ancestors.map((ancestor) => ({
                key: `go-${ancestor.id}`,
                label: ancestor.title,
                icon: HEADER_ICONS.folder,
                onPress: () => router.push(breadcrumbHref(ancestor) as any),
              })),
            },
          ]}
        />
      }
    >
      <NoteTreeList
        nodes={nodes}
        gridMode={gridMode}
        summary={
          summary ? (
            <AppText variant="footnote" tone="secondary" style={styles.summary}>
              {summary}
            </AppText>
          ) : null
        }
        state={
          childrenQuery.isPending || (folderQuery.isPending && nodes.length === 0)
            ? "loading"
            : gone || !childPages
              ? "error"
              : "ready"
        }
        onRetry={refresh}
        error={
          <NotOpened
            what="folder"
            error={folderQuery.error ?? childrenQuery.error}
            retrying={childrenQuery.isFetching || folderQuery.isFetching}
            onRetry={refresh}
          />
        }
        empty={
          <EmptyState
            icon={FolderSimple}
            title="This folder is empty"
            text="Add a note or another folder."
            action={{ label: "New note or folder", onPress: () => setCreateOpen(true) }}
          />
        }
        refreshing={
          childrenQuery.isFetching && !childrenQuery.isPending && !childrenQuery.isFetchingNextPage
        }
        onRefresh={refresh}
        onLoadMore={() => {
          if (hasNextPage && !childrenQuery.isFetchingNextPage) void childrenQuery.fetchNextPage();
        }}
        loadingMore={childrenQuery.isFetchingNextPage}
      />

      <CreateNoteSheet
        visible={createOpen}
        onClose={() => setCreateOpen(false)}
        parentId={id}
        accessMode={folderAccessMode}
        lockSpace
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  summary: { paddingHorizontal: GUTTER, paddingTop: SPACE.sm, paddingBottom: SPACE.sm },
});
