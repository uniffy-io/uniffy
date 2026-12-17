import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useAuth } from "@core/providers/AuthContext";
import { notesApi } from "@features/notes/notesApi";
import { noteToPlain, referenceToAncestor, stripMarkdown } from "@features/notes/noteSerializer";
import type { NoteAncestor, SerializedNote } from "@features/notes/noteSerializer";
import { NOTE_PAGE_SIZE, noteTreeKeys } from "@features/notes/noteTree";
import { formatRelativeSeconds } from "@shared/lib/dateFormatting";
import { NodeType, NoteListOrder, NoteSection } from "@uniffy/proto/notes/v1/notes_pb";

export type NoteListItem = SerializedNote & {
  snippet: string;
  editedAt: string;
  refCount: number;
};

function deriveListItem(note: SerializedNote): NoteListItem {
  // A canvas keeps board JSON in `content`; running it through stripMarkdown
  // spills raw JSON into the snippet.
  const isCanvas = note.nodeType === NodeType.CANVAS;
  const snippet = isCanvas ? "" : stripMarkdown(note.content || "").slice(0, 120);

  const editedAt = note.updatedAt ? formatRelativeSeconds(note.updatedAt.seconds) : "just now";

  return {
    ...note,
    snippet,
    editedAt,
    refCount: note.outgoingReferences.length,
  };
}

/** The viewer's most recently edited notes and canvases, with bodies for their snippets. */
export function useRecentNotes(limit: number) {
  const { organizationId } = useAuth();

  return useQuery({
    queryKey: ["notes", organizationId, "recent", limit],
    queryFn: async () => {
      const response = await notesApi.listNotes({
        organizationId: organizationId!,
        order: NoteListOrder.RECENT,
        nodeTypes: [NodeType.NOTE, NodeType.CANVAS],
        limit,
        includeContent: true,
      });
      return response.notes.map((n) => deriveListItem(noteToPlain(n)));
    },
    enabled: !!organizationId,
  });
}

export interface NotesTrashPage {
  notes: SerializedNote[];
  nextCursor: string | null;
  /** Set on the first page only. */
  counts?: { total: number; capped: boolean };
}

/** Deleted notes the viewer can see, newest deletion first. */
export function useNotesTrash() {
  const { organizationId, user } = useAuth();
  const userId = user?.id;

  return useInfiniteQuery({
    queryKey: noteTreeKeys.trash(organizationId, userId),
    enabled: !!organizationId && !!userId,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }): Promise<NotesTrashPage> => {
      const response = await notesApi.listNotes({
        organizationId: organizationId!,
        section: NoteSection.TRASH,
        limit: NOTE_PAGE_SIZE,
        cursor: pageParam,
        includeCounts: pageParam === undefined,
      });
      return {
        notes: response.notes.map(noteToPlain),
        nextCursor: response.nextCursor ?? null,
        counts:
          pageParam === undefined
            ? { total: response.totalCount, capped: response.countsCapped }
            : undefined,
      };
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

export type NoteDetail = SerializedNote & { ancestors: NoteAncestor[] };

export function useNote(noteId: string | undefined) {
  const { organizationId } = useAuth();

  return useQuery({
    queryKey: ["note", organizationId, noteId],
    queryFn: async (): Promise<NoteDetail> => {
      const response = await notesApi.getNote({
        noteId: noteId!,
        organizationId: organizationId!,
      });
      if (!response.note) throw new Error("Note not found");
      return {
        ...noteToPlain(response.note),
        ancestors: response.ancestors.map(referenceToAncestor),
      };
    },
    enabled: !!organizationId && !!noteId,
  });
}

export function useNoteBacklinks(noteId: string | undefined) {
  const { organizationId } = useAuth();

  return useQuery({
    queryKey: ["note-backlinks", organizationId, noteId],
    queryFn: async () => {
      const response = await notesApi.getBacklinks({
        noteId: noteId!,
        organizationId: organizationId!,
      });
      return response.backlinks.map((bl) => ({
        id: bl.id,
        title: bl.title,
        slug: bl.slug,
      }));
    },
    enabled: !!organizationId && !!noteId,
  });
}
