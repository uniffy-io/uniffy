import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useAuth } from "@core/providers/AuthContext";
import { notesApi } from "@features/notes/notesApi";
import { noteToPlain, referenceToAncestor } from "@features/notes/noteSerializer";
import { previewText } from "@shared/lib/previewText";
import type { NoteAncestor, SerializedNote } from "@features/notes/noteSerializer";
import { NOTE_PAGE_SIZE, noteTreeKeys } from "@features/notes/noteTree";
import { formatCompactAge } from "@shared/lib/dateFormatting";
import { NodeType, NoteListOrder, NoteSection } from "@uniffy/proto/notes/v1/notes_pb";

export type NoteListItem = SerializedNote & {
  /** The start of the text, at least as long as the line a list shows of it. */
  snippet: string;
  editedAt: string;
  refCount: number;
};

const SNIPPET_LENGTH = 120;

/** The text of a note on one line of a list. */
export function noteSnippet(text: string, title: string): string {
  return previewText(text, title).slice(0, SNIPPET_LENGTH);
}

/** The names of its mentions are looked up, so the start goes no further than a list shows it. */
function openingOf(content: string, title: string): string {
  for (let size = 4 * SNIPPET_LENGTH; size < content.length; size *= 2) {
    const start = content.slice(0, size);
    if (previewText(start, title).length > 2 * SNIPPET_LENGTH) return start;
  }
  return content;
}

function deriveListItem(note: SerializedNote): NoteListItem {
  // The content of a canvas is the JSON of its board.
  const isCanvas = note.nodeType === NodeType.CANVAS;
  const snippet = isCanvas ? "" : openingOf(note.content || "", note.title);

  const editedAt = note.updatedAt ? formatCompactAge(note.updatedAt.seconds) : "now";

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

export const noteKey = (organizationId: string | null, noteId: string | undefined) => [
  "note",
  organizationId,
  noteId,
];

export function useNote(noteId: string | undefined) {
  const { organizationId } = useAuth();

  return useQuery({
    queryKey: noteKey(organizationId, noteId),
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
