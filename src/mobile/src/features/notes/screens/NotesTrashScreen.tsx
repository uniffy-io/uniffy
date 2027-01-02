import React, { useMemo } from "react";
import { FileText, FolderSimple, SelectionAll } from "phosphor-react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { IconTile } from "@shared/components/IconTile";
import { TrashScreen } from "@shared/components/TrashScreen";
import { usePullRefresh } from "@shared/hooks/usePullRefresh";
import { readState } from "@shared/lib/failedRead";
import type { SerializedNote } from "@features/notes/noteSerializer";
import { formatNoteCount } from "@features/notes/noteTree";
import { useEmptyNotesTrash, useRestoreNote } from "@features/notes/useNoteMutations";
import { useNotesTrash } from "@features/notes/useNotes";
import { NodeType } from "@uniffy/proto/notes/v1/notes_pb";

const KIND_ICON: Partial<Record<number, PhosphorIcon>> = {
  [NodeType.FOLDER]: FolderSimple,
  [NodeType.CANVAS]: SelectionAll,
};

export function NotesTrashScreen() {
  const trash = useNotesTrash();
  const restoreNote = useRestoreNote();
  const emptyTrash = useEmptyNotesTrash();

  const notes = useMemo(() => {
    const seen = new Set<string>();
    const out: SerializedNote[] = [];
    for (const note of (trash.data?.pages ?? []).flatMap((page) => page.notes)) {
      if (seen.has(note.id)) continue;
      seen.add(note.id);
      out.push(note);
    }
    return out;
  }, [trash.data]);

  const counts = trash.data?.pages[0]?.counts;
  const countLabel = counts
    ? `${formatNoteCount(counts.total, counts.capped)} ${counts.total === 1 && !counts.capped ? "item" : "items"}`
    : undefined;

  const refresh = usePullRefresh(trash.refetch);

  return (
    <TrashScreen
      entries={notes.map((note) => ({
        key: note.id,
        title: note.title || "Untitled",
        leading: <IconTile icon={KIND_ICON[note.nodeType] ?? FileText} />,
        deletedAt: note.deletedAt?.seconds,
        actions: [
          {
            icon: HEADER_ICONS.restore,
            label: "Restore",
            onPress: () => restoreNote.mutate(note.id),
          },
        ],
      }))}
      subtitle={countLabel}
      state={readState(trash)}
      onRetry={() => void trash.refetch()}
      emptyText="Deleted notes show up here."
      everything={countLabel ? `${countLabel} in the trash` : "Everything in the trash"}
      onEmptyTrash={() => emptyTrash.mutate()}
      emptying={emptyTrash.isPending}
      hasMore={trash.hasNextPage}
      onLoadMore={() => {
        if (trash.hasNextPage && !trash.isFetchingNextPage) void trash.fetchNextPage();
      }}
      loadingMore={trash.isFetchingNextPage}
      loadMoreFailed={trash.isFetchNextPageError}
      onRetryMore={() => void trash.fetchNextPage()}
      {...refresh}
    />
  );
}
