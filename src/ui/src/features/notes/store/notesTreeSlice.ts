import { createSlice } from "@reduxjs/toolkit";
import type { PayloadAction } from "@reduxjs/toolkit";
import { AccessMode, ContentType } from "@uniffy/proto/common/v1/common_pb";
import {
  copyNote,
  createNote,
  deleteNote,
  emptyNotesTrash,
  moveNote,
  restoreNote,
  syncNotesAccess,
  updateNote,
  updateNoteIcon,
  type NoteAncestor,
  type SerializedNote,
} from "@/features/notes/store/notesThunks";
import { removeNote } from "@/features/notes/store/notesSlice";
import { loadTrashPage, loadTreeBranch } from "@/features/notes/store/notesTreeThunks";
import {
  emptyTrash,
  emptyTreeModel,
  markTrashStale,
  markTreeStale,
  mergeBranchPage,
  mergeTrashPage,
  placeRow,
  removeFromTrash,
  removeRow,
  renameRow,
  revealRow,
  type ParentVisibility,
  type TreeModel,
  type TreeRow,
} from "@/features/notes/store/notesTreeModel";
import { setContentAccessMode } from "@/features/permissions/store/permissionsThunks";
import {
  TREE_SECTIONS,
  sectionForNote,
  treeTypeToNodeType,
} from "@/features/notes/utils/notesTreeUtils";

export type {
  TreeBranch,
  TreeNode,
  TrashItem,
  TrashListing,
} from "@/features/notes/store/notesTreeModel";

interface NotesTreeState extends TreeModel {
  expandedNodes: string[];
  selectedNodeId: string | null;
}

const initialState: NotesTreeState = {
  ...emptyTreeModel(),
  expandedNodes: ["personal"],
  selectedNodeId: null,
};

/** A note returned by a single-note RPC: it does not report whether children exist. */
function rowOf(note: SerializedNote): TreeRow {
  return { ...note, hasChildren: undefined };
}

function expand(state: NotesTreeState, ids: readonly string[]): void {
  for (const id of ids) {
    if (!state.expandedNodes.includes(id)) state.expandedNodes.push(id);
  }
}

/** Placement of a note whose visible ancestors are known: under its parent only when the parent
 * is the last of them and sits in the same section. */
function parentVisibility(
  note: SerializedNote,
  ancestors: readonly NoteAncestor[],
  viewerId: string,
): ParentVisibility {
  const parent = ancestors[ancestors.length - 1];
  if (!note.parentId || parent?.id !== note.parentId) return "hidden";
  return sectionForNote(parent, viewerId) === sectionForNote(note, viewerId) ? "visible" : "hidden";
}

/** Re-places a note after a single-note RPC, when the tree has loaded anything to place it in. */
function place(state: NotesTreeState, note: SerializedNote): void {
  if (!state.viewerId) return;
  if (note.isDeleted) {
    removeRow(state, note.id, true);
    return;
  }
  placeRow(state, rowOf(note), state.viewerId);
}

export const notesTreeSlice = createSlice({
  name: "notesTree",
  initialState,
  reducers: {
    toggleNodeExpanded: (state, action: PayloadAction<string>) => {
      const index = state.expandedNodes.indexOf(action.payload);
      if (index === -1) state.expandedNodes.push(action.payload);
      else state.expandedNodes.splice(index, 1);
    },

    expandNode: (state, action: PayloadAction<string>) => {
      expand(state, [action.payload]);
    },

    /** Expands every section and every folder already loaded; deeper levels load as they open. */
    expandAll: (state) => {
      expand(state, TREE_SECTIONS);
      expand(
        state,
        Object.values(state.nodes)
          .filter((node) => node.type === "folder" && node.hasChildren)
          .map((node) => node.id),
      );
    },

    collapseAll: (state) => {
      state.expandedNodes = [];
    },

    setExpandedNodesFromStorage: (state, action: PayloadAction<string[]>) => {
      state.expandedNodes = action.payload;
    },

    setSelectedNode: (state, action: PayloadAction<string | null>) => {
      state.selectedNodeId = action.payload;
    },

    /** Optimistic rename while the RPC runs; its response settles the title. */
    renameTreeNode: (state, action: PayloadAction<{ nodeId: string; title: string }>) => {
      renameRow(state, action.payload.nodeId, action.payload.title);
    },

    /** Shows the opened note: places it and its ancestors of its section, and expands the path. */
    revealTreeNote: (
      state,
      action: PayloadAction<{ note: SerializedNote; ancestors: NoteAncestor[]; viewerId: string }>,
    ) => {
      const { note, ancestors, viewerId } = action.payload;
      if (note.isDeleted || !viewerId) return;
      state.viewerId ??= viewerId;
      expand(state, revealRow(state, rowOf(note), ancestors, viewerId));
    },

    /** Reloads every loaded listing when it is next shown, keeping rows until it lands. */
    refreshNotesTree: (state) => {
      markTreeStale(state);
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(loadTreeBranch.pending, (state, action) => {
        const { key } = action.meta.arg;
        const branch = state.branches[key];
        if (branch) {
          branch.status = "loading";
          branch.stale = false;
        } else {
          state.branches[key] = { childIds: [], nextCursor: null, status: "loading", stale: false };
        }
      })
      .addCase(loadTreeBranch.fulfilled, (state, action) => {
        const { key, viewerId, rows, nextCursor, firstPage } = action.payload;
        state.viewerId = viewerId;
        mergeBranchPage(state, key, rows, { firstPage, nextCursor });
      })
      .addCase(loadTreeBranch.rejected, (state, action) => {
        // A condition skip never started, so the branch keeps the state it had.
        const branch = state.branches[action.meta.arg.key];
        if (!branch || action.meta.condition) return;
        // A failed load waits for a refresh instead of retrying on every render.
        branch.status = action.meta.aborted ? "idle" : "error";
      })
      .addCase(loadTrashPage.pending, (state) => {
        state.trash.status = "loading";
        state.trash.stale = false;
      })
      .addCase(loadTrashPage.fulfilled, (state, action) => {
        mergeTrashPage(state, action.payload.items, action.payload);
      })
      .addCase(loadTrashPage.rejected, (state, action) => {
        if (action.meta.condition) return;
        state.trash.status = action.meta.aborted ? "idle" : "error";
      })
      .addCase(createNote.fulfilled, (state, action) => {
        // A new note has no children yet, so its listing flag is right.
        if (state.viewerId) placeRow(state, action.payload, state.viewerId);
      })
      .addCase(copyNote.fulfilled, (state, action) => {
        place(state, action.payload);
      })
      .addCase(updateNote.fulfilled, (state, action) => {
        place(state, action.payload);
      })
      .addCase(updateNoteIcon.fulfilled, (state, action) => {
        place(state, action.payload);
      })
      .addCase(moveNote.fulfilled, (state, action) => {
        place(state, action.payload);
      })
      .addCase(restoreNote.fulfilled, (state, action) => {
        removeFromTrash(state, action.payload.id, true);
        place(state, action.payload);
      })
      .addCase(deleteNote.fulfilled, (state, action) => {
        const { noteId, permanent } = action.payload;
        removeRow(state, noteId, true);
        if (permanent) removeFromTrash(state, noteId, false);
        else markTrashStale(state);
      })
      .addCase(emptyNotesTrash.fulfilled, (state) => {
        state.trash = { ...emptyTrash(), status: "loaded", totalCount: 0 };
      })
      .addCase(removeNote, (state, action) => {
        removeRow(state, action.payload, false);
      })
      .addCase(syncNotesAccess.fulfilled, (state, action) => {
        const { viewerId, placed, lost } = action.payload;
        if (!state.viewerId || state.viewerId !== viewerId) return;
        for (const id of lost) removeRow(state, id, false);
        for (const { note, ancestors } of placed) {
          if (note.isDeleted) {
            removeRow(state, note.id, true);
            continue;
          }
          placeRow(state, rowOf(note), viewerId, parentVisibility(note, ancestors, viewerId));
        }
      })
      // The share dialog sets the policy without MoveNote; the resolved mode decides the section.
      .addCase(setContentAccessMode.fulfilled, (state, action) => {
        if (action.meta.arg.contentType !== ContentType.NOTE || !state.viewerId) return;
        const node = state.nodes[action.meta.arg.contentId];
        const { policy } = action.payload;
        const accessMode = policy.effectiveAccessMode ?? policy.accessMode;
        if (!node || accessMode === AccessMode.UNSPECIFIED) return;
        placeRow(
          state,
          {
            id: node.id,
            title: node.title,
            nodeType: treeTypeToNodeType(node.type),
            icon: node.icon,
            accessMode,
            ownerId: node.ownerId,
            parentId: node.parentId,
            hasChildren: node.hasChildren,
          },
          state.viewerId,
        );
      });
  },
});

export const {
  toggleNodeExpanded,
  expandNode,
  expandAll,
  collapseAll,
  setExpandedNodesFromStorage,
  setSelectedNode,
  renameTreeNode,
  revealTreeNote,
  refreshNotesTree,
} = notesTreeSlice.actions;

export const notesTreeReducer = notesTreeSlice.reducer;
