import { describe, expect, it } from "vitest";
import { combineReducers } from "@reduxjs/toolkit";
import { AccessMode } from "@uniffy/proto/common/v1/common_pb";
import { NodeType } from "@uniffy/proto/notes/v1/notes_pb";
import {
  notesReducer,
  removeNote,
  setCurrentNote,
  setNote,
} from "@/features/notes/store/notesSlice";
import { notesTreeReducer } from "@/features/notes/store/notesTreeSlice";
import { loadTreeBranch } from "@/features/notes/store/notesTreeThunks";
import { deleteNote, fetchNote, type SerializedNote } from "@/features/notes/store/notesThunks";
import type { TreeSection } from "@/features/notes/utils/notesTreeUtils";
import { isRoutedNoteLost, viewRoutedNote } from "@/features/notes/utils/landing";

const VIEWER = "alice";

function note(id: string, nodeType = NodeType.NOTE, isDeleted = false): SerializedNote {
  return { id, nodeType, isDeleted } as SerializedNote;
}

describe("isRoutedNoteLost", () => {
  it("loses a note that is gone or was trashed while open", () => {
    expect(isRoutedNoteLost({}, "gone", false)).toBe(true);
    expect(
      isRoutedNoteLost({ trashed: note("trashed", NodeType.NOTE, true) }, "trashed", false),
    ).toBe(true);
    expect(isRoutedNoteLost({ open: note("open") }, "open", false)).toBe(false);
  });

  it("keeps a note opened from the trash", () => {
    expect(
      isRoutedNoteLost({ trashed: note("trashed", NodeType.NOTE, true) }, "trashed", true),
    ).toBe(false);
  });
});

describe("open note deleted or unshared", () => {
  const reducer = combineReducers({ notes: notesReducer, notesTree: notesTreeReducer });
  type State = ReturnType<typeof reducer>;

  function row(id: string, title: string, ownerId = VIEWER): SerializedNote {
    return {
      id,
      title,
      ownerId,
      accessMode: AccessMode.OWNER_ONLY,
      content: `${title} body`,
      nodeType: NodeType.NOTE,
    } as SerializedNote;
  }

  function sidebar(state: State, section: TreeSection): string[] {
    return state.notesTree.branches[section]?.childIds ?? [];
  }

  function loadSection(state: State, section: TreeSection, rows: SerializedNote[]): State {
    const arg = { key: section };
    const page = { key: section, viewerId: VIEWER, rows, nextCursor: null, firstPage: true };
    state = reducer(state, loadTreeBranch.pending("load", arg));
    return reducer(state, loadTreeBranch.fulfilled(page, "load", arg));
  }

  const other = row("other", "Runbook");

  /** The notes page with `open` routed and on screen, the way it loads a note. */
  function openOnPage(open: SerializedNote, section: "personal" | "shared") {
    let state = reducer(undefined, { type: "init" });
    if (section === "shared") {
      state = loadSection(state, "shared", [open]);
      state = loadSection(state, "personal", [other]);
    } else {
      state = loadSection(state, "personal", [open, other]);
    }
    state = reducer(state, setCurrentNote(open.id));
    state = reducer(state, fetchNote.fulfilled(open, "fetch", open.id));
    const shown = viewRoutedNote(state.notes.notes, open.id, false, null);
    expect(shown.lost).toBe(false);
    return { state, shown: shown.note };
  }

  it("keeps a note unshared while open on screen as last shown while the sidebar prunes it", () => {
    const open = row("unshared", "Shared plan", "bob");
    let { state, shown } = openOnPage(open, "shared");
    expect(sidebar(state, "shared")).toEqual([open.id]);

    // The notification stream drops a note whose access went, from the store and the sidebar.
    state = reducer(state, removeNote(open.id));
    expect(state.notes.currentNoteId).toBeNull();
    expect(sidebar(state, "shared")).toEqual([]);
    expect(sidebar(state, "personal")).toEqual(["other"]);
    const view = viewRoutedNote(state.notes.notes, open.id, false, shown);
    expect(view).toEqual({ note: shown, lost: true });
    expect(view.note?.content).toBe("Shared plan body");
  });

  it("keeps a note moved to the trash while open on screen as last shown, gone from the sidebar", () => {
    const open = row("trashed", "Draft plan");
    let { state, shown } = openOnPage(open, "personal");

    state = reducer(
      state,
      deleteNote.fulfilled({ noteId: open.id, permanent: false }, "delete", { noteId: open.id }),
    );
    expect(state.notes.notes[open.id].isDeleted).toBe(true);
    expect(sidebar(state, "personal")).toEqual(["other"]);
    expect(state.notesTree.nodes[open.id]).toBeUndefined();
    const view = viewRoutedNote(state.notes.notes, open.id, false, shown);
    expect(view.lost).toBe(true);
    expect(view.note).toBe(shown);
    expect(view.note?.isDeleted).toBeFalsy();
  });

  it("shows the stored note again when it comes back while on screen", () => {
    const open = row("restored", "Plan");
    let { state, shown } = openOnPage(open, "personal");
    state = reducer(
      state,
      deleteNote.fulfilled({ noteId: open.id, permanent: false }, "delete", { noteId: open.id }),
    );
    expect(viewRoutedNote(state.notes.notes, open.id, false, shown).lost).toBe(true);

    const restored = { ...open, content: "Plan body, restored" };
    state = reducer(state, setNote(restored));
    expect(viewRoutedNote(state.notes.notes, open.id, false, shown)).toEqual({
      note: restored,
      lost: false,
    });
  });

  it("lets go of the lost note once the user navigates", () => {
    const open = row("left", "Old plan");
    let { state, shown } = openOnPage(open, "personal");
    state = reducer(state, removeNote(open.id));
    // Navigating to another note loads it, as the route does.
    state = reducer(state, fetchNote.fulfilled(other, "fetch-other", other.id));

    expect(viewRoutedNote(state.notes.notes, "other", false, shown)).toEqual({
      note: state.notes.notes.other,
      lost: false,
    });
    expect(viewRoutedNote(state.notes.notes, "missing", false, shown)).toEqual({
      note: null,
      lost: true,
    });
  });
});
