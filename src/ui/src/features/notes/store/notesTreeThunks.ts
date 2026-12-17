import { createAsyncThunk } from "@reduxjs/toolkit";
import type { Note } from "@uniffy/proto/notes/v1/notes_pb";
import { notesApi } from "@/features/notes/api/notesApi";
import type { RootState } from "@/app/store";
import { noteSectionToProto } from "@/features/notes/store/notesThunks";
import type { TrashItem, TreeRow } from "@/features/notes/store/notesTreeModel";
import { isTreeSection, nodeTypeToTreeType } from "@/features/notes/utils/notesTreeUtils";

export const TREE_PAGE_SIZE = 200;

function iconOf(note: Note): TreeRow["icon"] {
  return note.icon
    ? { type: note.icon.iconType as "icon" | "emoji", value: note.icon.value }
    : undefined;
}

function noteToTreeRow(note: Note): TreeRow {
  return {
    id: note.id,
    title: note.title,
    nodeType: note.nodeType,
    icon: iconOf(note),
    accessMode: note.accessMode,
    ownerId: note.ownerId,
    parentId: note.parentId ?? null,
    hasChildren: note.hasChildren,
  };
}

function noteToTrashItem(note: Note): TrashItem {
  return {
    id: note.id,
    title: note.title,
    type: nodeTypeToTreeType(note.nodeType),
    icon: iconOf(note),
  };
}

function organizationOf(state: RootState): string {
  const organizationId = state.auth.currentOrganizationId;
  if (!organizationId) throw new Error("No organization selected");
  return organizationId;
}

export interface TreeBranchPage {
  key: string;
  viewerId: string;
  rows: TreeRow[];
  nextCursor: string | null;
  firstPage: boolean;
}

/** One page of a section's roots (key is the section) or of a folder's children in its section. */
export const loadTreeBranch = createAsyncThunk<
  TreeBranchPage,
  { key: string; more?: boolean },
  { state: RootState; rejectValue: string }
>(
  "notesTree/loadBranch",
  async ({ key, more }, { getState, rejectWithValue }) => {
    try {
      const state = getState();
      const tree = state.notesTree;
      const section = isTreeSection(key) ? key : tree.nodes[key].section;
      const response = await notesApi.listNotes({
        organizationId: organizationOf(state),
        section: noteSectionToProto(section),
        parentId: isTreeSection(key) ? "" : key,
        limit: TREE_PAGE_SIZE,
        cursor: more ? (tree.branches[key]?.nextCursor ?? undefined) : undefined,
      });
      return {
        key,
        viewerId: state.auth.user?.id ?? "",
        rows: response.notes.map(noteToTreeRow),
        nextCursor: response.nextCursor ?? null,
        firstPage: !more,
      };
    } catch (error) {
      return rejectWithValue(error instanceof Error ? error.message : "Failed to load notes");
    }
  },
  {
    condition: ({ key, more }, { getState }) => {
      const tree = getState().notesTree;
      if (!isTreeSection(key) && !tree.nodes[key]) return false;
      const branch = tree.branches[key];
      if (branch?.status === "loading") return false;
      return !more || Boolean(branch?.nextCursor);
    },
  },
);

export interface TrashPage {
  items: TrashItem[];
  nextCursor: string | null;
  firstPage: boolean;
  totalCount?: number;
  countsCapped?: boolean;
}

/** One page of the trash, newest deletion first; the first page carries the capped count. */
export const loadTrashPage = createAsyncThunk<
  TrashPage,
  { more?: boolean } | void,
  { state: RootState; rejectValue: string }
>(
  "notesTree/loadTrash",
  async (params, { getState, rejectWithValue }) => {
    try {
      const state = getState();
      const more = Boolean(params?.more);
      const response = await notesApi.listNotes({
        organizationId: organizationOf(state),
        section: noteSectionToProto("trash"),
        limit: TREE_PAGE_SIZE,
        cursor: more ? (state.notesTree.trash.nextCursor ?? undefined) : undefined,
        includeCounts: !more,
      });
      return {
        items: response.notes.map(noteToTrashItem),
        nextCursor: response.nextCursor ?? null,
        firstPage: !more,
        ...(more ? {} : { totalCount: response.totalCount, countsCapped: response.countsCapped }),
      };
    } catch (error) {
      return rejectWithValue(error instanceof Error ? error.message : "Failed to load the trash");
    }
  },
  {
    condition: (params, { getState }) => {
      const trash = getState().notesTree.trash;
      if (trash.status === "loading") return false;
      return !params?.more || Boolean(trash.nextCursor);
    },
  },
);
