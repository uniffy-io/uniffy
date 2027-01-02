import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import { useAuth } from "@core/providers/AuthContext";
import { alertFailure } from "@shared/lib/alertFailure";
import { notesApi } from "@features/notes/notesApi";
import { noteToPlain } from "@features/notes/noteSerializer";
import {
  noteToTreeNode,
  noteTreeKeys,
  placementOf,
  sectionOfPlacement,
} from "@features/notes/noteTree";
import type { NotePlacement, NoteTreePage, TreeNode } from "@features/notes/noteTree";
import { permissionsApi } from "@shared/permissions/permissionsApi";
import { MEMBERS_KEY } from "@shared/permissions/usePermissions";
import { ContentType } from "@uniffy/proto/common/v1/common_pb";
import type { AccessMode } from "@uniffy/proto/common/v1/common_pb";
import type { Note, NodeType } from "@uniffy/proto/notes/v1/notes_pb";

type Scope = { queryClient: QueryClient; orgId: string | null; userId: string | undefined };

function useScope(): Scope {
  const { organizationId, user } = useAuth();
  return { queryClient: useQueryClient(), orgId: organizationId, userId: user?.id };
}

/** Refetches the lists a note enters or leaves at `placement`, and nothing else in the tree. */
function invalidatePlacement({ queryClient, orgId, userId }: Scope, placement: NotePlacement) {
  if (!userId) return;
  const section = sectionOfPlacement(placement, userId);
  queryClient.invalidateQueries({ queryKey: noteTreeKeys.roots(orgId, userId, section) });
  queryClient.invalidateQueries({ queryKey: noteTreeKeys.folders(orgId, userId, section) });
  if (placement.parentId) {
    queryClient.invalidateQueries({
      queryKey: noteTreeKeys.children(orgId, userId, placement.parentId),
    });
  }
}

function invalidateNote({ queryClient, orgId }: Scope, noteId: string) {
  queryClient.invalidateQueries({ queryKey: ["note", orgId, noteId] });
  queryClient.invalidateQueries({ queryKey: ["note-backlinks", orgId, noteId] });
}

/** The recent list and the graph read across sections, so any structural change reaches them. */
function invalidateCrossSectionViews({ queryClient, orgId }: Scope) {
  queryClient.invalidateQueries({ queryKey: ["notes", orgId] });
  queryClient.invalidateQueries({ queryKey: ["notes-graph", orgId] });
}

function invalidateTrash({ queryClient, orgId, userId }: Scope) {
  queryClient.invalidateQueries({ queryKey: noteTreeKeys.trash(orgId, userId) });
}

function placementOfNote(note: Note | undefined): NotePlacement | null {
  return note ? placementOf(noteToPlain(note)) : null;
}

/** Writes a saved note's display fields into every loaded tree page, so a rename costs no refetch. */
function patchTreeRows({ queryClient, orgId }: Scope, note: Note) {
  const fresh = noteToTreeNode(noteToPlain(note));
  const patch: Partial<TreeNode> = {
    title: fresh.title,
    icon: fresh.icon,
    updatedAt: fresh.updatedAt,
    editedAt: fresh.editedAt,
    tags: fresh.tags,
    refCount: fresh.refCount,
  };
  queryClient.setQueriesData<InfiniteData<NoteTreePage>>(
    { queryKey: noteTreeKeys.all(orgId) },
    (data) => {
      if (!data?.pages) return data;
      let changed = false;
      const pages = data.pages.map((page) => {
        if (!page.nodes.some((node) => node.id === fresh.id)) return page;
        changed = true;
        return {
          ...page,
          nodes: page.nodes.map((node) => (node.id === fresh.id ? { ...node, ...patch } : node)),
        };
      });
      return changed ? { ...data, pages } : data;
    },
  );
}

export function useCreateNote() {
  const scope = useScope();

  return useMutation({
    mutationFn: (args: {
      title: string;
      content: string;
      parentId?: string;
      accessMode?: AccessMode;
      nodeType?: NodeType;
    }) =>
      notesApi.createNote({
        organizationId: scope.orgId!,
        title: args.title,
        content: args.content,
        parentId: args.parentId,
        accessMode: args.accessMode,
        nodeType: args.nodeType,
      }),
    onSuccess: (data) => {
      const placement = placementOfNote(data.note);
      if (!placement) return;
      invalidatePlacement(scope, placement);
      invalidateCrossSectionViews(scope);
    },
  });
}

/** `networkMode` is "online" for the title of an open note, which waits for the network as its text does. */
export function useUpdateNote({ networkMode }: { networkMode?: "online" } = {}) {
  const scope = useScope();

  return useMutation({
    ...(networkMode && { networkMode }),
    mutationFn: (args: {
      noteId: string;
      title?: string;
      content?: string;
      baseContent?: string;
      /** Replacement set. Omit to leave tags untouched, [] to clear them. */
      tagIds?: string[];
      icon?: { iconType: string; value: string };
    }) =>
      notesApi.updateNote({
        noteId: args.noteId,
        organizationId: scope.orgId!,
        title: args.title,
        content: args.content,
        baseContent: args.baseContent,
        tagIds: args.tagIds !== undefined ? { ids: args.tagIds } : undefined,
        icon: args.icon,
      }),
    // Saves fire at typing cadence: lists take the saved row in place, and the cross-section
    // views refetch on their next mount or focus rather than on every keystroke.
    onSuccess: (data, variables) => {
      invalidateNote(scope, variables.noteId);
      if (data.note) patchTreeRows(scope, data.note);
      scope.queryClient.invalidateQueries({
        queryKey: ["notes", scope.orgId],
        refetchType: "none",
      });
      scope.queryClient.invalidateQueries({
        queryKey: ["notes-graph", scope.orgId],
        refetchType: "none",
      });
    },
  });
}

export function useDeleteNote() {
  const scope = useScope();

  return useMutation({
    mutationFn: (note: NotePlacement) =>
      notesApi.deleteNote({
        noteId: note.id,
        organizationId: scope.orgId!,
      }),
    onSuccess: (_data, note) => {
      invalidatePlacement(scope, note);
      invalidateTrash(scope);
      invalidateCrossSectionViews(scope);
      invalidateNote(scope, note.id);
    },
    onError: alertFailure("Could not delete", "It is still in your notes."),
  });
}

export function useRestoreNote() {
  const scope = useScope();

  return useMutation({
    mutationFn: (noteId: string) => notesApi.restoreNote({ noteId, organizationId: scope.orgId! }),
    onSuccess: (data, noteId) => {
      const placement = placementOfNote(data.note);
      if (placement) invalidatePlacement(scope, placement);
      invalidateTrash(scope);
      invalidateCrossSectionViews(scope);
      invalidateNote(scope, noteId);
    },
    onError: alertFailure("Could not restore", "It is still in the trash."),
  });
}

export function useEmptyNotesTrash() {
  const scope = useScope();

  return useMutation({
    mutationFn: () => notesApi.emptyTrash({ organizationId: scope.orgId! }),
    onSuccess: () => invalidateTrash(scope),
    onError: alertFailure("Could not empty trash", "The items are still there."),
  });
}

// A move can change the space, the parent folder, or both. Access mode lives on
// MoveNote and the parent on UpdateNote, so a cross-space move into a folder is
// two calls in that order - reparenting first would briefly place the note in a
// folder it has no business being in.
export function useMoveNote() {
  const scope = useScope();

  return useMutation({
    mutationFn: async (args: {
      from: NotePlacement;
      targetAccessMode?: AccessMode;
      /** The server refuses to leave only the owner while others were added. */
      removeMembers?: boolean;
      /** Empty string detaches the note from its folder. */
      parentId?: string;
    }) => {
      if (args.targetAccessMode !== undefined && args.removeMembers) {
        await permissionsApi.setAccessMode({
          organizationId: scope.orgId!,
          contentType: ContentType.NOTE,
          contentId: args.from.id,
          accessMode: args.targetAccessMode,
          removeMembersOnNarrow: true,
        });
      } else if (args.targetAccessMode !== undefined) {
        await notesApi.moveNote({
          noteId: args.from.id,
          organizationId: scope.orgId!,
          targetAccessMode: args.targetAccessMode,
        });
      }
      if (args.parentId !== undefined) {
        await notesApi.updateNote({
          noteId: args.from.id,
          organizationId: scope.orgId!,
          parentId: args.parentId,
        });
      }
    },
    // A cross-space move is two calls; the first can succeed while the second
    // fails (e.g. the server refuses a cycle another client created). Settled
    // instead of success so both the old and the intended place refresh to
    // whatever actually landed, and the failure is surfaced. A folder's children
    // keep their own space, so they become roots of the space it left: refreshing
    // the old section's roots shows them there.
    onSettled: (_data, _error, { from, targetAccessMode, parentId }) => {
      invalidatePlacement(scope, from);
      invalidatePlacement(scope, {
        ...from,
        accessMode: targetAccessMode ?? from.accessMode,
        parentId: parentId !== undefined ? parentId || null : from.parentId,
      });
      invalidateCrossSectionViews(scope);
      invalidateNote(scope, from.id);
      void scope.queryClient.invalidateQueries({ queryKey: MEMBERS_KEY });
    },
    onError: alertFailure("Could not move", "It may have changed elsewhere."),
  });
}
