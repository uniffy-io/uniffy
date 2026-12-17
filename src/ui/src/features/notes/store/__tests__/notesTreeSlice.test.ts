import { describe, expect, it } from "vitest";
import { combineReducers } from "@reduxjs/toolkit";
import { AccessMode, ContentType } from "@uniffy/proto/common/v1/common_pb";
import { NodeType } from "@uniffy/proto/notes/v1/notes_pb";
import { notesReducer } from "@/features/notes/store/notesSlice";
import { notesTreeReducer, revealTreeNote } from "@/features/notes/store/notesTreeSlice";
import { loadTrashPage, loadTreeBranch } from "@/features/notes/store/notesTreeThunks";
import {
  createNote,
  deleteNote,
  emptyNotesTrash,
  fetchFolderChildren,
  restoreNote,
  syncNotesAccess,
  updateNote,
  type SerializedNote,
} from "@/features/notes/store/notesThunks";
import type { TreeRow } from "@/features/notes/store/notesTreeModel";
import { noteRecordKey } from "@/features/notes/store/noteRecords";
import { setContentAccessMode } from "@/features/permissions/store/permissionsThunks";

const VIEWER = "alice";
const reducer = combineReducers({ notes: notesReducer, notesTree: notesTreeReducer });
type State = ReturnType<typeof reducer>;

function note(id: string, extra: Partial<SerializedNote> = {}): SerializedNote {
  return {
    id,
    title: id,
    ownerId: VIEWER,
    accessMode: AccessMode.OWNER_ONLY,
    nodeType: NodeType.NOTE,
    isDeleted: false,
    hasChildren: false,
    content: "",
    ...extra,
  } as SerializedNote;
}

function folderNote(id: string, extra: Partial<SerializedNote> = {}): SerializedNote {
  return note(id, { nodeType: NodeType.FOLDER, hasChildren: true, ...extra });
}

function loadBranch(state: State, key: string, rows: TreeRow[], nextCursor: string | null = null) {
  const arg = { key };
  state = reducer(state, loadTreeBranch.pending("load", arg));
  return reducer(
    state,
    loadTreeBranch.fulfilled(
      { key, viewerId: VIEWER, rows, nextCursor, firstPage: true },
      "load",
      arg,
    ),
  );
}

function loadTrash(state: State, ids: string[], totalCount: number): State {
  state = reducer(state, loadTrashPage.pending("trash", undefined));
  return reducer(
    state,
    loadTrashPage.fulfilled(
      {
        items: ids.map((id) => ({ id, title: id, type: "note" as const })),
        nextCursor: null,
        firstPage: true,
        totalCount,
        countsCapped: false,
      },
      "trash",
      undefined,
    ),
  );
}

const childrenOf = (state: State, key: string) => state.notesTree.branches[key]?.childIds ?? [];

function withPersonalFolder(): State {
  let state = reducer(undefined, { type: "init" });
  state = loadBranch(state, "personal", [folderNote("F")]);
  return loadBranch(state, "F", [note("a", { parentId: "F" })]);
}

describe("notes tree store", () => {
  it("places a created note in the folder it was created in", () => {
    let state = withPersonalFolder();
    const created = note("b", { parentId: "F" });
    state = reducer(state, createNote.fulfilled(created, "create", { title: "b", parentId: "F" }));
    expect(childrenOf(state, "F")).toEqual(["a", "b"]);
  });

  it("moves a re-parented note between branches", () => {
    let state = withPersonalFolder();
    const moved = note("a", { parentId: "" });
    state = reducer(state, updateNote.fulfilled(moved, "move", { noteId: "a", parentId: "" }));
    expect(childrenOf(state, "F")).toEqual([]);
    expect(childrenOf(state, "personal")).toEqual(["F", "a"]);
  });

  it("re-places a note whose access mode the share dialog changed", () => {
    let state = withPersonalFolder();
    state = loadBranch(state, "organization", []);
    state = reducer(
      state,
      setContentAccessMode.fulfilled(
        {
          policy: {
            ownerId: VIEWER,
            accessMode: AccessMode.UNSPECIFIED,
            baselineRole: null,
            callerRole: null,
            effectiveAccessMode: AccessMode.OPEN_TO_ORG,
          },
        },
        "share",
        {
          contentType: ContentType.NOTE,
          contentId: "a",
          accessMode: AccessMode.OPEN_TO_ORG,
          baselineRole: null,
        },
      ),
    );
    expect(childrenOf(state, "F")).toEqual([]);
    expect(childrenOf(state, "organization")).toEqual(["a"]);
    expect(state.notesTree.nodes.a.section).toBe("organization");
  });

  it("drops a trashed folder with its subtree and reloads the trash", () => {
    let state = withPersonalFolder();
    state = loadTrash(state, [], 0);
    state = reducer(
      state,
      deleteNote.fulfilled({ noteId: "F", permanent: false }, "delete", { noteId: "F" }),
    );
    expect(childrenOf(state, "personal")).toEqual([]);
    expect(state.notesTree.nodes.a).toBeUndefined();
    expect(state.notesTree.trash.stale).toBe(true);
  });

  it("restores from the trash into the tree and counts it out", () => {
    let state = withPersonalFolder();
    state = loadTrash(state, ["gone"], 3);
    const restored = note("gone", { parentId: "F" });
    state = reducer(state, restoreNote.fulfilled(restored, "restore", "gone"));
    expect(state.notesTree.trash.ids).toEqual([]);
    expect(state.notesTree.trash.totalCount).toBe(2);
    expect(childrenOf(state, "F")).toEqual(["a", "gone"]);
  });

  it("empties the trash without a reload", () => {
    let state = loadTrash(reducer(undefined, { type: "init" }), ["x", "y"], 2);
    state = reducer(state, emptyNotesTrash.fulfilled(undefined, "empty", undefined));
    expect(state.notesTree.trash).toMatchObject({ ids: [], totalCount: 0, status: "loaded" });
  });

  it("places a newly shared note and drops one whose access is gone", () => {
    let state = withPersonalFolder();
    state = loadBranch(state, "shared", [note("old", { ownerId: "bob" })]);
    const shared = note("new", { ownerId: "bob", parentId: "hiddenParent" });
    state = reducer(
      state,
      syncNotesAccess.fulfilled(
        { viewerId: VIEWER, placed: [{ note: shared, ancestors: [] }], lost: ["old"] },
        "sync",
        ["new", "old"],
      ),
    );
    expect(childrenOf(state, "shared")).toEqual(["new"]);
  });

  it("reveals an opened note under its ancestors and expands the path", () => {
    let state = reducer(undefined, { type: "init" });
    const opened = note("deep", { parentId: "B" });
    state = reducer(
      state,
      revealTreeNote({
        note: opened,
        ancestors: [
          {
            id: "A",
            title: "A",
            nodeType: NodeType.FOLDER,
            accessMode: AccessMode.OWNER_ONLY,
            ownerId: VIEWER,
          },
          {
            id: "B",
            title: "B",
            nodeType: NodeType.FOLDER,
            accessMode: AccessMode.OWNER_ONLY,
            ownerId: VIEWER,
          },
        ],
        viewerId: VIEWER,
      }),
    );
    expect(childrenOf(state, "personal")).toEqual(["A"]);
    expect(childrenOf(state, "B")).toEqual(["deep"]);
    expect(state.notesTree.expandedNodes).toEqual(expect.arrayContaining(["personal", "A", "B"]));
  });
});

describe("folder listings", () => {
  function listed(): State {
    let state = reducer(undefined, { type: "init" });
    const arg = { folderId: "F" };
    state = reducer(state, fetchFolderChildren.pending("list", arg));
    return reducer(
      state,
      fetchFolderChildren.fulfilled(
        {
          folderId: "F",
          notes: [folderNote("sub", { parentId: "F" }), note("n", { parentId: "F" })],
          nextCursor: null,
          firstPage: true,
          totalCount: 2,
          folderCount: 1,
          countsCapped: false,
        },
        "list",
        arg,
      ),
    );
  }

  it("ignores a folder id that names an Object.prototype member", () => {
    const arg = { folderId: "__proto__" };
    const state = reducer(
      reducer(undefined, { type: "init" }),
      fetchFolderChildren.pending("list", arg),
    );
    expect(Object.keys(state.notes.folderChildren)).toEqual([noteRecordKey("__proto__")]);
    expect(Object.prototype).not.toHaveProperty("loading");
  });

  it("lists a note created in the folder and counts it", () => {
    let state = listed();
    state = reducer(
      state,
      createNote.fulfilled(note("m", { parentId: "F" }), "create", { title: "m" }),
    );
    expect(state.notes.folderChildren[noteRecordKey("F")].ids).toEqual(["sub", "m", "n"]);
    expect(state.notes.folderChildren[noteRecordKey("F")].totalCount).toBe(3);
  });

  it("unlists a trashed child and moves a re-parented one", () => {
    let state = listed();
    state = reducer(
      state,
      deleteNote.fulfilled({ noteId: "sub", permanent: false }, "delete", { noteId: "sub" }),
    );
    expect(state.notes.folderChildren[noteRecordKey("F")]).toMatchObject({
      ids: ["n"],
      folderCount: 0,
    });
    state = reducer(
      state,
      updateNote.fulfilled(note("n", { parentId: "" }), "move", { noteId: "n", parentId: "" }),
    );
    expect(state.notes.folderChildren[noteRecordKey("F")]).toMatchObject({
      ids: [],
      totalCount: 0,
    });
  });
});
