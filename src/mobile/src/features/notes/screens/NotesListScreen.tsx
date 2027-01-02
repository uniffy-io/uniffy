import React, { useState } from "react";
import { router } from "expo-router";
import { ChipRow } from "@shared/components/ChipRow";
import { ControlRow } from "@shared/components/ControlRow";
import { EmptyState } from "@shared/components/EmptyState";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { usePullRefresh } from "@shared/hooks/usePullRefresh";
import { CONTENT_ICONS } from "@shared/lib/contentIcons";
import { AccessMode } from "@uniffy/proto/common/v1/common_pb";
import { CreateNoteSheet } from "@features/notes/components/CreateNoteSheet";
import { NoteTreeList } from "@features/notes/components/NoteTreeList";
import type { ContentBucket } from "@features/notes/noteSerializer";
import { useNotesView } from "@features/notes/notesView";
import { useMergedSectionRoots } from "@features/notes/useNotesTree";

type FilterKey = "all" | ContentBucket;

const SECTIONS: ContentBucket[] = ["personal", "shared", "organization"];

const FILTERS: { value: FilterKey; label: string }[] = [
  { value: "all", label: "All" },
  { value: "personal", label: "Personal" },
  { value: "shared", label: "Shared" },
  { value: "organization", label: "Organization" },
];

const EMPTY: Record<FilterKey, { title: string; text: string }> = {
  all: { title: "No notes yet", text: "Write the first one." },
  personal: { title: "No personal notes yet", text: "Notes only you can open show up here." },
  shared: { title: "Nothing shared with you yet", text: "Notes that others share show up here." },
  organization: {
    title: "No organization notes yet",
    text: "Notes the whole organization can open show up here.",
  },
};

export function NotesListScreen() {
  const { gridMode, order, menu } = useNotesView("root");
  const [createOpen, setCreateOpen] = useState(false);
  const [filter, setFilter] = useState<FilterKey>("all");

  // Creating while a space is filtered should land in that space, the way web
  // creates into whichever sidebar section the action came from.
  const createAccessMode =
    filter === "organization" ? AccessMode.OPEN_TO_ORG : AccessMode.OWNER_ONLY;

  const roots = useMergedSectionRoots(filter === "all" ? SECTIONS : [filter], order);

  const refresh = usePullRefresh(roots.refresh);

  return (
    <Screen
      header={
        <ScreenHeader
          variant="root"
          title="Notes"
          actions={[
            {
              key: "new",
              label: "New note or folder",
              icon: HEADER_ICONS.add,
              onPress: () => setCreateOpen(true),
            },
          ]}
          menu={[
            ...menu,
            {
              items: [
                {
                  key: "graph",
                  label: "Knowledge graph",
                  icon: HEADER_ICONS.graph,
                  onPress: () => router.push("/notes/graph"),
                },
                {
                  key: "trash",
                  label: "Trash",
                  icon: HEADER_ICONS.trash,
                  onPress: () => router.push("/notes/trash"),
                },
              ],
            },
          ]}
        />
      }
    >
      <NoteTreeList
        nodes={roots.items}
        gridMode={gridMode}
        controlRow={
          <ControlRow>
            <ChipRow items={FILTERS} value={filter} onChange={setFilter} />
          </ControlRow>
        }
        state={roots.isError ? "error" : roots.isLoading ? "loading" : "ready"}
        onRetry={roots.refresh}
        empty={
          <EmptyState
            icon={CONTENT_ICONS.NOTE}
            {...EMPTY[filter]}
            action={
              filter === "shared"
                ? undefined
                : {
                    label: "New note",
                    onPress: () => router.push(`/notes/edit?accessMode=${createAccessMode}` as any),
                  }
            }
          />
        }
        {...refresh}
        onLoadMore={roots.loadMore}
        loadingMore={roots.isFetchingMore}
      />

      <CreateNoteSheet
        visible={createOpen}
        onClose={() => setCreateOpen(false)}
        accessMode={createAccessMode}
      />
    </Screen>
  );
}
