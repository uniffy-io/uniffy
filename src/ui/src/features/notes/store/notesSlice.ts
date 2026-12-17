import { createSlice } from "@reduxjs/toolkit";
import type { PayloadAction } from "@reduxjs/toolkit";
import {
  fetchRecentNotes,
  fetchFolderChildren,
  fetchNote,
  prefetchNote,
  createNote,
  updateNote,
  updateNoteIcon,
  deleteNote,
  restoreNote,
  moveNote,
  copyNote,
  noteAncestorsLoaded,
  syncNotesAccess,
  type NoteAncestor,
  type SerializedNote,
} from "@/features/notes/store/notesThunks";
import { setContentAccessMode } from "@/features/permissions/store/permissionsThunks";
import { isSafeRecordKey } from "@/shared/utils/recordKeys";
import { ContentType } from "@uniffy/proto/common/v1/common_pb";
import { NodeType } from "@uniffy/proto/notes/v1/notes_pb";

function normalizeNote(note: SerializedNote): SerializedNote {
  return note;
}

/** Preserve existing `content` when the incoming note came from a listing, which sends none. */
function mergeNote(existing: SerializedNote | undefined, incoming: SerializedNote): SerializedNote {
  if (!existing || incoming.content) {
    return normalizeNote(incoming);
  }
  return normalizeNote({ ...incoming, content: existing.content });
}

/** The loaded children of one folder, in every section, for the folder screen. */
export interface FolderListing {
  ids: string[];
  nextCursor: string | null;
  loading: boolean;
  loaded: boolean;
  totalCount: number | null;
  folderCount: number | null;
  countsCapped: boolean;
}

interface NotesState {
  notes: Record<string, SerializedNote>;
  /** Visible ancestors of opened notes, root first. */
  ancestors: Record<string, NoteAncestor[]>;
  folderChildren: Record<string, FolderListing>;
  currentNoteId: string | null;
  openTabs: string[];
  activeTabIndex: number;
  loading: boolean;
  loadingNoteId: string | null;
  creatingNote: boolean;
  savingNote: boolean;
  error: string | null;
  backlinks: Record<string, Array<{ id: string; title: string; slug: string }>>;
}

const initialState: NotesState = {
  notes: {},
  ancestors: {},
  folderChildren: {},
  currentNoteId: null,
  openTabs: [],
  activeTabIndex: 0,
  loading: false,
  loadingNoteId: null,
  creatingNote: false,
  savingNote: false,
  error: null,
  backlinks: {},
};

function sortListing(state: NotesState, listing: FolderListing): void {
  listing.ids = listing.ids
    .filter((id) => state.notes[id])
    .sort((a, b) => {
      const first = state.notes[a];
      const second = state.notes[b];
      const firstFolder = first.nodeType === NodeType.FOLDER;
      const secondFolder = second.nodeType === NodeType.FOLDER;
      if (firstFolder !== secondFolder) return firstFolder ? -1 : 1;
      return first.title.localeCompare(second.title, undefined, { sensitivity: "base" });
    });
}

function adjustCounts(listing: FolderListing, note: SerializedNote, delta: number): void {
  if (listing.countsCapped) return;
  if (listing.totalCount !== null) listing.totalCount = Math.max(0, listing.totalCount + delta);
  if (listing.folderCount !== null && note.nodeType === NodeType.FOLDER) {
    listing.folderCount = Math.max(0, listing.folderCount + delta);
  }
}

/** Drops a note from every folder listing that holds it. */
function unlist(state: NotesState, noteId: string): void {
  const note = state.notes[noteId];
  for (const listing of Object.values(state.folderChildren)) {
    if (!listing.ids.includes(noteId)) continue;
    listing.ids = listing.ids.filter((id) => id !== noteId);
    if (note) adjustCounts(listing, note, -1);
  }
}

/** Lists a live note under its parent's loaded listing; the note must already be stored. */
function list(state: NotesState, note: SerializedNote): void {
  const listing = note.parentId ? state.folderChildren[note.parentId] : undefined;
  if (!listing?.loaded || note.isDeleted || listing.ids.includes(note.id)) return;
  listing.ids.push(note.id);
  adjustCounts(listing, note, 1);
  sortListing(state, listing);
}

/** Moves a stored note to the listing its parent names now, or re-sorts it in place. */
function relist(state: NotesState, note: SerializedNote): void {
  const listedUnder = Object.entries(state.folderChildren).find(([, listing]) =>
    listing.ids.includes(note.id),
  );
  if (listedUnder && listedUnder[0] === note.parentId && !note.isDeleted) {
    sortListing(state, listedUnder[1]);
    return;
  }
  unlist(state, note.id);
  list(state, note);
}

function forget(state: NotesState, noteId: string): void {
  unlist(state, noteId);
  delete state.notes[noteId];
  delete state.ancestors[noteId];
  if (state.currentNoteId === noteId) state.currentNoteId = null;
  state.openTabs = state.openTabs.filter((id) => id !== noteId);
  if (state.activeTabIndex >= state.openTabs.length) {
    state.activeTabIndex = Math.max(0, state.openTabs.length - 1);
  }
}

export const notesSlice = createSlice({
  name: "notes",
  initialState,
  reducers: {
    setNotes: (state, action: PayloadAction<SerializedNote[]>) => {
      state.notes = {};
      action.payload.forEach((note) => {
        state.notes[note.id] = normalizeNote(note);
      });
    },

    setNote: (state, action: PayloadAction<SerializedNote>) => {
      state.notes[action.payload.id] = normalizeNote(action.payload);
    },

    removeNote: (state, action: PayloadAction<string>) => {
      forget(state, action.payload);
    },

    setCurrentNote: (state, action: PayloadAction<string | null>) => {
      state.currentNoteId = action.payload;
    },

    addTab: (state, action: PayloadAction<string>) => {
      if (!state.openTabs.includes(action.payload)) {
        state.openTabs.push(action.payload);
      }
      state.activeTabIndex = state.openTabs.indexOf(action.payload);
    },

    removeTab: (state, action: PayloadAction<string>) => {
      const index = state.openTabs.indexOf(action.payload);
      if (index !== -1) {
        state.openTabs.splice(index, 1);
        if (state.activeTabIndex >= state.openTabs.length) {
          state.activeTabIndex = Math.max(0, state.openTabs.length - 1);
        }
      }
    },

    setActiveTab: (state, action: PayloadAction<number>) => {
      state.activeTabIndex = action.payload;
    },

    setLoading: (state, action: PayloadAction<boolean>) => {
      state.loading = action.payload;
    },

    setLoadingNoteId: (state, action: PayloadAction<string | null>) => {
      state.loadingNoteId = action.payload;
    },

    setError: (state, action: PayloadAction<string | null>) => {
      state.error = action.payload;
    },

    clearNotes: (state) => {
      state.notes = {};
      state.ancestors = {};
      state.folderChildren = {};
      state.currentNoteId = null;
      state.openTabs = [];
      state.activeTabIndex = 0;
      state.backlinks = {};
    },

    clearError: (state) => {
      state.error = null;
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchRecentNotes.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(fetchRecentNotes.fulfilled, (state, action) => {
        state.loading = false;
        for (const note of action.payload) {
          state.notes[note.id] = mergeNote(state.notes[note.id], note);
        }
      })
      .addCase(fetchRecentNotes.rejected, (state, action) => {
        state.loading = false;
        state.error = action.payload ?? "Failed to fetch notes";
      });

    builder
      .addCase(fetchFolderChildren.pending, (state, action) => {
        const { folderId } = action.meta.arg;
        // The folder id comes from the URL.
        if (!isSafeRecordKey(folderId)) return;
        state.folderChildren[folderId] ??= {
          ids: [],
          nextCursor: null,
          loading: false,
          loaded: false,
          totalCount: null,
          folderCount: null,
          countsCapped: false,
        };
        state.folderChildren[folderId].loading = true;
      })
      .addCase(fetchFolderChildren.fulfilled, (state, action) => {
        const page = action.payload;
        if (!isSafeRecordKey(page.folderId)) return;
        const listing = state.folderChildren[page.folderId];
        if (!listing) return;
        for (const note of page.notes) {
          state.notes[note.id] = mergeNote(state.notes[note.id], note);
        }
        const pageIds = page.notes.map((note) => note.id);
        listing.ids = page.firstPage
          ? pageIds
          : [...listing.ids, ...pageIds.filter((id) => !listing.ids.includes(id))];
        listing.nextCursor = page.nextCursor;
        listing.loading = false;
        listing.loaded = true;
        if (page.totalCount !== undefined) {
          listing.totalCount = page.totalCount;
          listing.folderCount = page.folderCount ?? 0;
          listing.countsCapped = page.countsCapped ?? false;
        }
      })
      .addCase(fetchFolderChildren.rejected, (state, action) => {
        const { folderId } = action.meta.arg;
        if (!isSafeRecordKey(folderId)) return;
        const listing = state.folderChildren[folderId];
        if (listing && !action.meta.condition) listing.loading = false;
      });

    builder.addCase(noteAncestorsLoaded, (state, action) => {
      const { noteId, ancestors } = action.payload;
      if (!isSafeRecordKey(noteId)) return;
      state.ancestors[noteId] = ancestors;
    });

    builder
      .addCase(fetchNote.pending, (state, action) => {
        state.loadingNoteId = action.meta.arg;
      })
      .addCase(fetchNote.fulfilled, (state, action) => {
        state.loadingNoteId = null;
        state.notes[action.payload.id] = normalizeNote(action.payload);
      })
      .addCase(fetchNote.rejected, (state, action) => {
        state.loadingNoteId = null;
        state.error = action.payload ?? "Failed to fetch note";
      });

    // Only fills a note listed without content; the open's own fetch may already have landed.
    builder.addCase(prefetchNote.fulfilled, (state, action) => {
      const note = action.payload;
      if (!note || state.notes[note.id]?.content) return;
      state.notes[note.id] = normalizeNote(note);
    });

    builder
      .addCase(createNote.pending, (state) => {
        state.creatingNote = true;
        state.error = null;
      })
      .addCase(createNote.fulfilled, (state, action) => {
        state.creatingNote = false;
        state.notes[action.payload.id] = normalizeNote(action.payload);
        state.currentNoteId = action.payload.id;
        list(state, action.payload);
      })
      .addCase(createNote.rejected, (state, action) => {
        state.creatingNote = false;
        state.error = action.payload ?? "Failed to create note";
      });

    builder
      .addCase(updateNote.pending, (state) => {
        state.savingNote = true;
      })
      .addCase(updateNote.fulfilled, (state, action) => {
        state.savingNote = false;
        const note = action.payload;
        state.notes[note.id] = normalizeNote(note);
        relist(state, note);
        // Breadcrumbs of notes below it show its new title.
        for (const path of Object.values(state.ancestors)) {
          const entry = path.find((ancestor) => ancestor.id === note.id);
          if (entry) entry.title = note.title;
        }
      })
      .addCase(updateNote.rejected, (state, action) => {
        state.savingNote = false;
        state.error = action.payload ?? "Failed to update note";
      });

    builder
      .addCase(updateNoteIcon.pending, (state) => {
        state.savingNote = true;
      })
      .addCase(updateNoteIcon.fulfilled, (state, action) => {
        state.savingNote = false;
        state.notes[action.payload.id] = normalizeNote(action.payload);
      })
      .addCase(updateNoteIcon.rejected, (state, action) => {
        state.savingNote = false;
        state.error = action.payload ?? "Failed to update note icon";
      });

    builder.addCase(deleteNote.fulfilled, (state, action) => {
      const { noteId, permanent } = action.payload;
      unlist(state, noteId);
      if (permanent) {
        delete state.notes[noteId];
        delete state.ancestors[noteId];
      } else {
        const note = state.notes[noteId];
        if (note) note.isDeleted = true;
      }
      if (state.currentNoteId === noteId) {
        state.currentNoteId = null;
      }
      state.openTabs = state.openTabs.filter((id) => id !== noteId);
    });

    builder.addCase(restoreNote.fulfilled, (state, action) => {
      state.notes[action.payload.id] = normalizeNote(action.payload);
      list(state, action.payload);
    });

    builder.addCase(moveNote.fulfilled, (state, action) => {
      state.notes[action.payload.id] = normalizeNote(action.payload);
    });

    // Keep the in-memory note row aligned with the selected policy so access-mode UI updates without a refetch.
    builder.addCase(setContentAccessMode.fulfilled, (state, action) => {
      if (action.meta.arg.contentType !== ContentType.NOTE) return;
      const note = state.notes[action.meta.arg.contentId];
      if (!note) return;
      note.accessMode = action.payload.policy.accessMode;
      note.baselineRole = action.payload.policy.baselineRole;
    });

    builder.addCase(copyNote.fulfilled, (state, action) => {
      state.notes[action.payload.id] = normalizeNote(action.payload);
      list(state, action.payload);
    });

    // A note whose access changed: a stored row takes the fresh policy, a lost one goes, the
    // same way a revocation removes it.
    builder.addCase(syncNotesAccess.fulfilled, (state, action) => {
      for (const noteId of action.payload.lost) forget(state, noteId);
      for (const { note, ancestors } of action.payload.placed) {
        if (state.notes[note.id]) {
          state.notes[note.id] = mergeNote(state.notes[note.id], note);
        }
        if (state.ancestors[note.id]) state.ancestors[note.id] = ancestors;
      }
    });
  },
});

export const {
  setNotes,
  setNote,
  removeNote,
  setCurrentNote,
  addTab,
  removeTab,
  setActiveTab,
  setLoading,
  setLoadingNoteId,
  setError,
  clearError,
  clearNotes,
} = notesSlice.actions;

export const notesReducer = notesSlice.reducer;

export {
  fetchNote,
  prefetchNote,
  createNote,
  updateNote,
  deleteNote,
  restoreNote,
  moveNote,
  copyNote,
} from "@/features/notes/store/notesThunks";
