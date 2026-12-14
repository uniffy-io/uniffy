import { createAsyncThunk, createSlice } from "@reduxjs/toolkit";
import type { PayloadAction } from "@reduxjs/toolkit";
import type { Folder } from "@uniffy/proto/files/v1/files_pb";
import type { RootState } from "@/app/store";
import { filesApi } from "@/features/files/api/filesApi";
import { fileToPlain, type SerializedFile } from "@/features/files/store/filesThunks";
import type { SerializedFolder } from "@/features/files/store/filesTreeThunks";

export const TRASH_PAGE_SIZE = 100;

const folderToPlain = (folder: Folder): SerializedFolder => ({
  id: folder.id,
  name: folder.name,
  parentId: folder.parentId,
  accessMode: folder.accessMode,
  ownerId: folder.ownerId,
  isDeleted: folder.isDeleted,
});

export interface TrashFolderSummary {
  itemCount: number;
  sizeBytes: number;
}

export type TrashStatus = "idle" | "loading" | "loadingMore" | "succeeded" | "failed";

export interface TrashState {
  /** The level shown: a trashed folder, or null for what was deleted on its own. */
  currentFolderId: string | null;
  /** The level's folders, then its files, each newest deleted first, in server order. */
  folders: SerializedFolder[];
  files: SerializedFile[];
  /** The opened folder and its trashed ancestors, outermost first. */
  path: SerializedFolder[];
  /** Trashed direct children of each loaded folder. */
  summaries: Record<string, TrashFolderSummary>;
  nextCursor: string | null;
  status: TrashStatus;
  failedPage: "first" | "next" | null;
  error: string | null;
  /** Only the response to this request may write the level; anything older is stale. */
  requestId: string | null;
}

const initialState: TrashState = {
  currentFolderId: null,
  folders: [],
  files: [],
  path: [],
  summaries: {},
  nextCursor: null,
  status: "idle",
  failedPage: null,
  error: null,
  requestId: null,
};

interface TrashPage {
  folderId: string | null;
  folders: SerializedFolder[];
  files: SerializedFile[];
  path: SerializedFolder[];
  summaries: Record<string, TrashFolderSummary>;
  nextCursor: string | null;
}

type ThunkConfig = { state: RootState; rejectValue: string };

async function loadTrashPage(
  state: RootState,
  folderId: string | null,
  cursor: string | undefined,
): Promise<TrashPage> {
  const organizationId = state.auth.currentOrganizationId;
  if (!organizationId) throw new Error("No organization selected");
  const response = await filesApi.listTrash({
    organizationId,
    folderId: folderId ?? undefined,
    cursor,
    pageSize: TRASH_PAGE_SIZE,
  });
  const summaries: Record<string, TrashFolderSummary> = {};
  for (const [id, summary] of Object.entries(response.folderSummaries)) {
    summaries[id] = { itemCount: summary.itemCount, sizeBytes: Number(summary.sizeBytes) };
  }
  return {
    folderId,
    folders: response.folders.map(folderToPlain),
    files: response.files.map(fileToPlain),
    path: response.path.map(folderToPlain),
    summaries,
    nextCursor: response.nextCursor || null,
  };
}

/** First page of the level the page shows. */
export const fetchTrash = createAsyncThunk<TrashPage, void, ThunkConfig>(
  "trash/fetch",
  async (_, { getState, rejectWithValue }) => {
    const state = getState();
    try {
      return await loadTrashPage(state, state.trash.currentFolderId, undefined);
    } catch (error) {
      return rejectWithValue(error instanceof Error ? error.message : "Failed to load trash");
    }
  },
);

/** The page after the last loaded one, or a retry of it; an ask while one loads is dropped. */
export const fetchMoreTrash = createAsyncThunk<TrashPage, void, ThunkConfig>(
  "trash/fetchMore",
  async (_, { getState, rejectWithValue }) => {
    const state = getState();
    try {
      return await loadTrashPage(
        state,
        state.trash.currentFolderId,
        state.trash.nextCursor ?? undefined,
      );
    } catch (error) {
      return rejectWithValue(error instanceof Error ? error.message : "Failed to load trash");
    }
  },
  {
    condition: (_, { getState }) => {
      const { nextCursor, status, failedPage } = getState().trash;
      return (
        !!nextCursor && (status === "succeeded" || (status === "failed" && failedPage === "next"))
      );
    },
  },
);

const resetLevel = (state: TrashState) => {
  state.folders = [];
  state.files = [];
  state.path = [];
  state.summaries = {};
  state.nextCursor = null;
  state.status = "idle";
  state.failedPage = null;
  state.error = null;
  state.requestId = null;
};

const trashSlice = createSlice({
  name: "trash",
  initialState,
  reducers: {
    setTrashFolderId: (state, action: PayloadAction<string | null>) => {
      if (state.currentFolderId === action.payload) return;
      state.currentFolderId = action.payload;
      resetLevel(state);
    },
    removeTrashFile: (state, action: PayloadAction<string>) => {
      state.files = state.files.filter((f) => f.id !== action.payload);
    },
    removeTrashFolder: (state, action: PayloadAction<string>) => {
      state.folders = state.folders.filter((f) => f.id !== action.payload);
      delete state.summaries[action.payload];
    },
    clearTrash: (state) => {
      state.currentFolderId = null;
      resetLevel(state);
      state.status = "succeeded";
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchTrash.pending, (state, action) => {
        state.status = "loading";
        state.failedPage = null;
        state.error = null;
        state.requestId = action.meta.requestId;
      })
      .addCase(fetchTrash.fulfilled, (state, action) => {
        if (state.requestId !== action.meta.requestId) return;
        if (action.payload.folderId !== state.currentFolderId) return;
        const { folders, files, path, summaries, nextCursor } = action.payload;
        Object.assign(state, { folders, files, path, summaries, nextCursor });
        state.status = "succeeded";
        state.requestId = null;
      })
      .addCase(fetchTrash.rejected, (state, action) => {
        if (state.requestId !== action.meta.requestId) return;
        state.status = "failed";
        state.failedPage = "first";
        state.error = action.payload ?? "Failed to load trash";
        state.requestId = null;
      })
      .addCase(fetchMoreTrash.pending, (state, action) => {
        state.status = "loadingMore";
        state.failedPage = null;
        state.requestId = action.meta.requestId;
      })
      .addCase(fetchMoreTrash.fulfilled, (state, action) => {
        if (state.requestId !== action.meta.requestId) return;
        if (action.payload.folderId !== state.currentFolderId) return;
        // A row restored or deleted elsewhere between pages can come back once more.
        const folderIds = new Set(state.folders.map((f) => f.id));
        const fileIds = new Set(state.files.map((f) => f.id));
        state.folders.push(...action.payload.folders.filter((f) => !folderIds.has(f.id)));
        state.files.push(...action.payload.files.filter((f) => !fileIds.has(f.id)));
        Object.assign(state.summaries, action.payload.summaries);
        state.nextCursor = action.payload.nextCursor;
        state.status = "succeeded";
        state.requestId = null;
      })
      .addCase(fetchMoreTrash.rejected, (state, action) => {
        if (state.requestId !== action.meta.requestId) return;
        state.status = "failed";
        state.failedPage = "next";
        state.error = action.payload ?? "Failed to load trash";
        state.requestId = null;
      });
  },
});

export const { setTrashFolderId, removeTrashFile, removeTrashFolder, clearTrash } =
  trashSlice.actions;
export const trashReducer = trashSlice.reducer;
