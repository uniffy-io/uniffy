import { createAction, createAsyncThunk } from "@reduxjs/toolkit";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError } from "@connectrpc/connect";
import type { Dispatch, UnknownAction } from "@reduxjs/toolkit";
import { notesApi } from "@/features/notes/api/notesApi";
import { noteIdOfRecordKey, noteRecordKey } from "@/features/notes/store/noteRecords";
import type { RootState, AppDispatch } from "@/app/store";
import type { Note, NoteReference } from "@uniffy/proto/notes/v1/notes_pb";
import { NodeType, NoteListOrder, NoteSection } from "@uniffy/proto/notes/v1/notes_pb";
import type { AccessMode, ContentRole } from "@uniffy/proto/common/v1/common_pb";
import type { TreeSection } from "@/features/notes/utils/notesTreeUtils";
import { bulkUpsertTags } from "@/features/tags/store/tagsSlice";
import { tagToPlain } from "@/features/tags/store/tagsThunks";

const getOrganizationId = (state: RootState): string => {
  const orgId = state.auth.currentOrganizationId;
  if (!orgId) {
    throw new Error("No organization selected");
  }
  return orgId;
};

// Bigints become numbers; tag ids stay on the row while Tag objects hydrate into the tags slice.
const noteToPlain = (note: Note) => ({
  id: note.id,
  organizationId: note.organizationId,
  ownerId: note.ownerId,
  accessMode: note.accessMode,
  baselineRole: note.baselineRole ?? null,
  userRole: note.userRole,
  nodeType: note.nodeType,
  title: note.title,
  content: note.content,
  slug: note.slug,
  isDeleted: note.isDeleted,
  version: typeof note.version === "bigint" ? Number(note.version) : note.version,
  parentId: note.parentId,
  hasChildren: note.hasChildren,
  tagIds: note.tags.map((t) => t.id),
  metadata: { ...note.metadata },
  createdAt: note.createdAt
    ? {
        seconds:
          typeof note.createdAt.seconds === "bigint"
            ? Number(note.createdAt.seconds)
            : note.createdAt.seconds,
        nanos:
          typeof note.createdAt.nanos === "bigint"
            ? Number(note.createdAt.nanos)
            : note.createdAt.nanos,
      }
    : undefined,
  updatedAt: note.updatedAt
    ? {
        seconds:
          typeof note.updatedAt.seconds === "bigint"
            ? Number(note.updatedAt.seconds)
            : note.updatedAt.seconds,
        nanos:
          typeof note.updatedAt.nanos === "bigint"
            ? Number(note.updatedAt.nanos)
            : note.updatedAt.nanos,
      }
    : undefined,
  deletedAt: note.deletedAt
    ? {
        seconds:
          typeof note.deletedAt.seconds === "bigint"
            ? Number(note.deletedAt.seconds)
            : note.deletedAt.seconds,
        nanos:
          typeof note.deletedAt.nanos === "bigint"
            ? Number(note.deletedAt.nanos)
            : note.deletedAt.nanos,
      }
    : undefined,
  outgoingReferences: [...note.outgoingReferences],
  icon: note.icon
    ? {
        type: note.icon.iconType as "icon" | "emoji",
        value: note.icon.value,
      }
    : undefined,
});

function hydrateNoteTags(dispatch: Dispatch<UnknownAction>, notes: ReadonlyArray<Note>): void {
  const seen = new Map<string, ReturnType<typeof tagToPlain>>();
  for (const note of notes) {
    for (const tag of note.tags) {
      if (!seen.has(tag.id)) {
        seen.set(tag.id, tagToPlain(tag));
      }
    }
  }
  if (seen.size === 0) return;
  dispatch(bulkUpsertTags(Array.from(seen.values())));
}

export type SerializedNote = ReturnType<typeof noteToPlain>;

/** A visible ancestor of an opened note, as `GetNote` lists them. */
export interface NoteAncestor {
  id: string;
  title: string;
  nodeType: NodeType;
  accessMode: number;
  ownerId: string;
  icon?: { type: "icon" | "emoji"; value: string };
}

const referenceToAncestor = (reference: NoteReference): NoteAncestor => ({
  id: reference.id,
  title: reference.title,
  nodeType: reference.nodeType,
  accessMode: reference.accessMode,
  ownerId: reference.ownerId,
  icon: reference.icon
    ? { type: reference.icon.iconType as "icon" | "emoji", value: reference.icon.value }
    : undefined,
});

/** Ancestors of a note arrived with it; dispatched before the note lands so a reveal sees both. */
export const noteAncestorsLoaded = createAction<{ noteId: string; ancestors: NoteAncestor[] }>(
  "notes/ancestorsLoaded",
);

const NOTE_SECTION_TO_PROTO: Record<TreeSection | "trash", NoteSection> = {
  personal: NoteSection.PERSONAL,
  shared: NoteSection.SHARED,
  organization: NoteSection.ORGANIZATION,
  trash: NoteSection.TRASH,
};

export function noteSectionToProto(section: TreeSection | "trash"): NoteSection {
  return NOTE_SECTION_TO_PROTO[section];
}

const RECENT_NOTES_LIMIT = 50;
export const FOLDER_PAGE_SIZE = 200;

/** The most recently updated live notes the user can open, for the dashboard. */
export const fetchRecentNotes = createAsyncThunk<
  SerializedNote[],
  { limit?: number } | void,
  { state: RootState; rejectValue: string }
>("notes/fetchRecentNotes", async (params, { getState, rejectWithValue, dispatch }) => {
  try {
    const response = await notesApi.listNotes({
      organizationId: getOrganizationId(getState()),
      order: NoteListOrder.RECENT,
      limit: params?.limit ?? RECENT_NOTES_LIMIT,
    });
    hydrateNoteTags(dispatch, response.notes);
    return response.notes.map(noteToPlain);
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to fetch notes");
  }
});

export interface FolderChildrenPage {
  folderId: string;
  notes: SerializedNote[];
  nextCursor: string | null;
  firstPage: boolean;
  totalCount?: number;
  folderCount?: number;
  countsCapped?: boolean;
}

/** One page of a folder's children in every section, the first with capped counts. */
export const fetchFolderChildren = createAsyncThunk<
  FolderChildrenPage,
  { folderId: string; more?: boolean },
  { state: RootState; rejectValue: string }
>(
  "notes/fetchFolderChildren",
  async ({ folderId, more }, { getState, rejectWithValue }) => {
    try {
      const state = getState();
      const cursor = more
        ? state.notes.folderChildren[noteRecordKey(folderId)]?.nextCursor
        : undefined;
      const response = await notesApi.listNotes({
        organizationId: getOrganizationId(state),
        parentId: folderId,
        limit: FOLDER_PAGE_SIZE,
        cursor: cursor ?? undefined,
        includeCounts: !more,
      });
      return {
        folderId,
        notes: response.notes.map(noteToPlain),
        nextCursor: response.nextCursor ?? null,
        firstPage: !more,
        ...(more
          ? {}
          : {
              totalCount: response.totalCount,
              folderCount: response.folderCount,
              countsCapped: response.countsCapped,
            }),
      };
    } catch (error) {
      return rejectWithValue(error instanceof Error ? error.message : "Failed to load folder");
    }
  },
  {
    condition: ({ folderId, more }, { getState }) => {
      const listing = getState().notes.folderChildren[noteRecordKey(folderId)];
      if (listing?.loading) return false;
      return !more || Boolean(listing?.nextCursor);
    },
  },
);

let landingRequest: { organizationId: string; promise: Promise<string | null> } | null = null;

async function findLandingNote(organizationId: string): Promise<string | null> {
  const opened = await notesApi.listNotes({
    organizationId,
    order: NoteListOrder.RECENT,
    nodeTypes: [NodeType.NOTE, NodeType.CANVAS],
    limit: 1,
  });
  if (opened.notes[0]) return opened.notes[0].id;
  const anything = await notesApi.listNotes({
    organizationId,
    order: NoteListOrder.RECENT,
    limit: 1,
  });
  return anything.notes[0]?.id ?? null;
}

/** The note `/notes` opens without a saved one: the most recently updated note or canvas, else
 * any live item, else none. */
export const resolveNotesLanding = createAsyncThunk<
  string | null,
  void,
  { state: RootState; rejectValue: string }
>("notes/resolveLanding", async (_, { getState, rejectWithValue }) => {
  try {
    const organizationId = getOrganizationId(getState());
    if (landingRequest?.organizationId !== organizationId) {
      const request = { organizationId, promise: findLandingNote(organizationId) };
      landingRequest = request;
      void request.promise
        .catch(() => undefined)
        .finally(() => {
          if (landingRequest === request) landingRequest = null;
        });
    }
    return await landingRequest.promise;
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to open notes");
  }
});

export interface FolderOption {
  id: string;
  title: string;
  hasChildren: boolean;
}

/** One page of folders for a folder picker; the picker keeps them, the store does not. */
export const fetchFolderOptions = createAsyncThunk<
  { folders: FolderOption[]; nextCursor: string | null },
  { section: TreeSection; parentId: string | null; cursor?: string },
  { state: RootState; rejectValue: string }
>("notes/fetchFolderOptions", async (params, { getState, rejectWithValue }) => {
  try {
    const response = await notesApi.listNotes({
      organizationId: getOrganizationId(getState()),
      section: noteSectionToProto(params.section),
      parentId: params.parentId ?? "",
      nodeTypes: [NodeType.FOLDER],
      limit: FOLDER_PAGE_SIZE,
      cursor: params.cursor,
    });
    return {
      folders: response.notes.map((note) => ({
        id: note.id,
        title: note.title,
        hasChildren: note.hasChildren,
      })),
      nextCursor: response.nextCursor ?? null,
    };
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to load folders");
  }
});

const ACCESS_SYNC_CONCURRENCY = 4;

export interface NoteAccessSync {
  viewerId: string;
  placed: Array<{ note: SerializedNote; ancestors: NoteAncestor[] }>;
  lost: string[];
}

/** Reads notes whose access changed for this user: the ones still visible come back with their
 * ancestors so the tree can place them, the ones gone are dropped. */
export const syncNotesAccess = createAsyncThunk<
  NoteAccessSync,
  string[],
  { state: RootState; rejectValue: string }
>("notes/syncAccess", async (noteIds, { getState, rejectWithValue, dispatch }) => {
  try {
    const state = getState();
    const organizationId = getOrganizationId(state);
    const result: NoteAccessSync = { viewerId: state.auth.user?.id ?? "", placed: [], lost: [] };
    for (let index = 0; index < noteIds.length; index += ACCESS_SYNC_CONCURRENCY) {
      const batch = noteIds.slice(index, index + ACCESS_SYNC_CONCURRENCY);
      const responses = await Promise.allSettled(
        batch.map((noteId) => notesApi.getNote({ noteId, organizationId })),
      );
      responses.forEach((response, position) => {
        if (response.status === "fulfilled" && response.value.note) {
          hydrateNoteTags(dispatch, [response.value.note]);
          result.placed.push({
            note: noteToPlain(response.value.note),
            ancestors: response.value.ancestors.map(referenceToAncestor),
          });
          return;
        }
        const code =
          response.status === "rejected" ? ConnectError.from(response.reason).code : null;
        if (code === null || code === Code.NotFound || code === Code.PermissionDenied) {
          result.lost.push(batch[position]);
        }
      });
    }
    return result;
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to refresh notes");
  }
});

/** Refreshes the stored ancestors of an open note after something above it moved. */
export const fetchNoteAncestors = createAsyncThunk<void, string, { state: RootState }>(
  "notes/fetchAncestors",
  async (noteId, { getState, dispatch }) => {
    try {
      const response = await notesApi.getNote({
        noteId,
        organizationId: getOrganizationId(getState()),
      });
      dispatch(
        noteAncestorsLoaded({ noteId, ancestors: response.ancestors.map(referenceToAncestor) }),
      );
    } catch {
      // Breadcrumbs keep the last known path; opening the note again reads it fresh.
    }
  },
);

export const emptyNotesTrash = createAsyncThunk<
  void,
  void,
  { state: RootState; rejectValue: string }
>("notes/emptyTrash", async (_, { getState, rejectWithValue }) => {
  try {
    await notesApi.emptyTrash({ organizationId: getOrganizationId(getState()) });
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to empty trash");
  }
});

export const fetchNote = createAsyncThunk<
  SerializedNote,
  string,
  { state: RootState; rejectValue: string }
>("notes/fetchNote", async (noteId, { getState, rejectWithValue, dispatch }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await notesApi.getNote({
      noteId,
      organizationId,
    });
    if (!response.note) {
      return rejectWithValue("Note not found");
    }
    hydrateNoteTags(dispatch, [response.note]);
    dispatch(
      noteAncestorsLoaded({ noteId, ancestors: response.ancestors.map(referenceToAncestor) }),
    );
    return noteToPlain(response.note);
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to fetch note");
  }
});

/** Loads a note listed without content alongside the route change that opens it, so the content
 * is usually in place when the editor switches. Opening the note still fetches it. */
export const prefetchNote = createAsyncThunk<SerializedNote | null, string, { state: RootState }>(
  "notes/prefetchNote",
  async (noteId, { getState, dispatch }) => {
    const state = getState();
    const organizationId = state.auth.currentOrganizationId;
    if (!organizationId || state.notes.notes[noteId]?.content) return null;
    try {
      const response = await notesApi.getNote({ noteId, organizationId });
      if (!response.note) return null;
      hydrateNoteTags(dispatch, [response.note]);
      dispatch(
        noteAncestorsLoaded({ noteId, ancestors: response.ancestors.map(referenceToAncestor) }),
      );
      return noteToPlain(response.note);
    } catch {
      // Opening the note owns visible errors and retries.
      return null;
    }
  },
);

export const createNote = createAsyncThunk<
  SerializedNote,
  {
    title: string;
    content?: string;
    accessMode?: AccessMode;
    baselineRole?: ContentRole;
    parentId?: string;
    tagIds?: string[];
    nodeType?: NodeType;
  },
  { state: RootState; rejectValue: string; dispatch: AppDispatch }
>("notes/createNote", async (params, { getState, rejectWithValue, dispatch }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await notesApi.createNote({
      organizationId,
      title: params.title,
      content: params.content ?? "",
      accessMode: params.accessMode,
      baselineRole: params.baselineRole,
      parentId: params.parentId,
      tagIds: params.tagIds ?? [],
      nodeType: params.nodeType ?? NodeType.NOTE,
    });
    if (!response.note) {
      return rejectWithValue("Failed to create note");
    }
    hydrateNoteTags(dispatch, [response.note]);
    return noteToPlain(response.note);
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to create note");
  }
});

export const updateNote = createAsyncThunk<
  SerializedNote,
  {
    noteId: string;
    title?: string;
    content?: string;
    baseContent?: string;
    tagIds?: string[];
    parentId?: string;
  },
  { state: RootState; rejectValue: string; dispatch: AppDispatch }
>("notes/updateNote", async (params, { getState, rejectWithValue, dispatch }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await notesApi.updateNote({
      noteId: params.noteId,
      organizationId,
      title: params.title,
      content: params.content,
      baseContent: params.baseContent,
      tagIds: params.tagIds !== undefined ? { ids: params.tagIds } : undefined,
      parentId: params.parentId,
    });
    if (!response.note) {
      return rejectWithValue("Failed to update note");
    }
    hydrateNoteTags(dispatch, [response.note]);
    if (params.parentId !== undefined) {
      // Breadcrumbs of the moved note, and of every open note below it, name the old path.
      const ancestors = getState().notes.ancestors;
      for (const [key, path] of Object.entries(ancestors)) {
        const noteId = noteIdOfRecordKey(key);
        if (noteId === params.noteId || path.some((entry) => entry.id === params.noteId)) {
          void dispatch(fetchNoteAncestors(noteId));
        }
      }
    }
    return noteToPlain(response.note);
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to update note");
  }
});

export const updateNoteIcon = createAsyncThunk<
  SerializedNote,
  {
    noteId: string;
    icon: { type: "icon" | "emoji"; value: string } | null;
  },
  { state: RootState; rejectValue: string }
>("notes/updateNoteIcon", async (params, { getState, rejectWithValue }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await notesApi.updateNote({
      noteId: params.noteId,
      organizationId,
      icon: params.icon
        ? {
            iconType: params.icon.type,
            value: params.icon.value,
          }
        : undefined,
    });
    if (!response.note) {
      return rejectWithValue("Failed to update note icon");
    }
    return noteToPlain(response.note);
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to update note icon");
  }
});

export const deleteNote = createAsyncThunk<
  { noteId: string; permanent: boolean },
  { noteId: string; permanent?: boolean },
  { state: RootState; rejectValue: string }
>("notes/deleteNote", async (params, { getState, rejectWithValue }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await notesApi.deleteNote({
      noteId: params.noteId,
      organizationId,
      permanent: params.permanent ?? false,
    });
    if (!response.success) {
      return rejectWithValue(response.message || "Failed to delete note");
    }
    return { noteId: params.noteId, permanent: params.permanent ?? false };
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to delete note");
  }
});

export const restoreNote = createAsyncThunk<
  SerializedNote,
  string,
  { state: RootState; rejectValue: string }
>("notes/restoreNote", async (noteId, { getState, rejectWithValue, dispatch }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await notesApi.restoreNote({
      noteId,
      organizationId,
    });
    if (!response.note) {
      return rejectWithValue("Failed to restore note");
    }
    hydrateNoteTags(dispatch, [response.note]);
    return noteToPlain(response.note);
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to restore note");
  }
});

export const fetchBacklinks = createAsyncThunk<
  { noteId: string; backlinks: Array<{ id: string; title: string; slug: string }> },
  string,
  { state: RootState; rejectValue: string }
>("notes/fetchBacklinks", async (noteId, { getState, rejectWithValue }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await notesApi.getBacklinks({
      noteId,
      organizationId,
    });
    return {
      noteId,
      backlinks: response.backlinks.map((b) => ({
        id: b.id,
        title: b.title,
        slug: b.slug,
      })),
    };
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to fetch backlinks");
  }
});

export const moveNote = createAsyncThunk<
  SerializedNote,
  { noteId: string; targetAccessMode: AccessMode; targetBaselineRole?: ContentRole },
  { state: RootState; rejectValue: string }
>("notes/moveNote", async (params, { getState, rejectWithValue, dispatch }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await notesApi.moveNote({
      noteId: params.noteId,
      organizationId,
      targetAccessMode: params.targetAccessMode,
      targetBaselineRole: params.targetBaselineRole,
    });
    if (!response.note) {
      return rejectWithValue("Failed to move note");
    }
    hydrateNoteTags(dispatch, [response.note]);
    return noteToPlain(response.note);
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to move note");
  }
});

export const copyNote = createAsyncThunk<
  SerializedNote,
  {
    noteId: string;
    targetAccessMode: AccessMode;
    targetBaselineRole?: ContentRole;
    title?: string;
  },
  { state: RootState; rejectValue: string }
>("notes/copyNote", async (params, { getState, rejectWithValue, dispatch }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await notesApi.copyNote({
      noteId: params.noteId,
      organizationId,
      targetAccessMode: params.targetAccessMode,
      targetBaselineRole: params.targetBaselineRole,
      title: params.title,
    });
    if (!response.note) {
      return rejectWithValue("Failed to copy note");
    }
    hydrateNoteTags(dispatch, [response.note]);
    return noteToPlain(response.note);
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to copy note");
  }
});

/** Server counts of readable notes updated per day, aligned with `dayStarts`; null on failure. */
export const fetchNoteActivity = createAsyncThunk<number[] | null, Date[], { state: RootState }>(
  "notes/fetchActivity",
  async (dayStarts, { getState }) => {
    try {
      const response = await notesApi.getNoteActivity({
        organizationId: getOrganizationId(getState()),
        dayStarts: dayStarts.map(timestampFromDate),
      });
      return response.counts;
    } catch {
      return null;
    }
  },
);
