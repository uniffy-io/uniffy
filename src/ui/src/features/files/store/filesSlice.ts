import { createSlice } from "@reduxjs/toolkit";
import type { PayloadAction } from "@reduxjs/toolkit";
import {
  fetchFilesPage,
  fetchFile,
  updateFile,
  deleteFile,
  restoreFile,
  fetchFileVersions,
  restoreFileVersion,
  moveItems,
  type SerializedFile,
  type SerializedFileVersion,
} from "@/features/files/store/filesThunks";
import { deleteFolder } from "@/features/files/store/filesTreeThunks";
import {
  cacheFiles,
  dropFile,
  fileListKey,
  invalidateFolderLists,
  invalidateListsForEdit,
  placeFile,
  removeFromLists,
  type FileList,
  type FilesSortBy,
  type FilesSortOrder,
  type FilesViewScope,
} from "@/features/files/store/fileLists";
import type { SerializedFilterCriteria } from "@/features/files/store/savedFiltersSlice";
import { rehydrateComplete, setCredentials } from "@/features/auth/store/authSlice";
import { filesFilterStorageKey } from "@/features/files/store/filesFilterStorage";

export type DetailsPanelTab = "info" | "metadata" | "permissions" | "versions";

/** Device-wide view prefs; nothing in it names an organization's content. */
const FILES_VIEW_STORAGE_KEY = "uniffy-files-view";

interface FilesViewSettings {
  viewMode: "grid" | "list";
  iconSize: number;
  sortBy: FilesSortBy;
  sortOrder: FilesSortOrder;
}

type ActiveFilter = FilesState["activeFilter"];
type FilesFilterScope = NonNullable<FilesState["filterScope"]>;

const VALID_SORT_BY = ["filename", "updated_at", "created_at", "size_bytes"];
const VALID_SORT_ORDER = ["asc", "desc"];

function noActiveFilter(): ActiveFilter {
  return { id: null, name: null, criteria: null };
}

function loadFilesViewSettings(): FilesViewSettings {
  try {
    const stored = localStorage.getItem(FILES_VIEW_STORAGE_KEY);
    if (stored) {
      const parsed = JSON.parse(stored);
      const settings: FilesViewSettings = {
        viewMode: parsed.viewMode === "list" ? "list" : "grid",
        iconSize:
          typeof parsed.iconSize === "number" ? Math.max(0, Math.min(3, parsed.iconSize)) : 1,
        sortBy: VALID_SORT_BY.includes(parsed.sortBy) ? parsed.sortBy : "updated_at",
        sortOrder: VALID_SORT_ORDER.includes(parsed.sortOrder) ? parsed.sortOrder : "desc",
      };
      // The device key must not hold one organization's filter for every org to read back.
      if (Object.keys(parsed).some((key) => !(key in settings))) saveFilesViewSettings(settings);
      return settings;
    }
  } catch {
    // ignore
  }
  return {
    viewMode: "grid",
    iconSize: 1,
    sortBy: "updated_at",
    sortOrder: "desc",
  };
}

function saveFilesViewSettings(settings: FilesViewSettings): void {
  try {
    localStorage.setItem(FILES_VIEW_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore
  }
}

function persistViewState(state: FilesState): void {
  saveFilesViewSettings({
    viewMode: state.viewMode,
    iconSize: state.iconSize,
    sortBy: state.filters.sortBy,
    sortOrder: state.filters.sortOrder,
  });
}

function filterStorageKey(scope: FilesFilterScope): string {
  return filesFilterStorageKey(scope.organizationId, scope.userId);
}

function loadActiveFilter(scope: FilesFilterScope): ActiveFilter {
  try {
    const stored = localStorage.getItem(filterStorageKey(scope));
    if (!stored) return noActiveFilter();
    const parsed = JSON.parse(stored) as Partial<ActiveFilter>;
    if (!parsed?.criteria || typeof parsed.criteria !== "object") return noActiveFilter();
    return {
      id: typeof parsed.id === "string" ? parsed.id : null,
      name: typeof parsed.name === "string" ? parsed.name : null,
      criteria: parsed.criteria,
    };
  } catch {
    return noActiveFilter();
  }
}

function persistActiveFilter(state: FilesState): void {
  if (!state.filterScope) return;
  try {
    const key = filterStorageKey(state.filterScope);
    if (state.activeFilter.criteria) localStorage.setItem(key, JSON.stringify(state.activeFilter));
    else localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

export interface FilesState {
  /** Cached rows shared by every list; bounded, see `evictFiles`. */
  filesById: Record<string, SerializedFile>;
  /** Loaded server listings by `fileListKey`. */
  lists: Record<string, FileList>;
  /** The list a mounted Files page shows, null once the page goes away; its rows are never evicted. */
  activeListKey: string | null;
  lastTouched: Record<string, number>;
  touchClock: number;
  deletedFileIds: string[];
  currentFileId: string | null;

  isSelectMode: boolean;
  selectedFileIds: string[];
  selectedFolderIds: string[];
  /** Anchor for shift+click range selection. */
  lastSelectedId: string | null;
  lastSelectedType: "file" | "folder" | null;

  loadingFileId: string | null;
  savingFile: boolean;

  error: string | null;

  filters: {
    searchQuery: string;
    sortBy: FilesSortBy;
    sortOrder: FilesSortOrder;
    showDeleted: boolean;
    /** null = root, "all" = all files */
    folderId: string | null;
    viewScope: FilesViewScope;
  };

  activeFilter: {
    id: string | null;
    name: string | null;
    criteria: SerializedFilterCriteria | null;
  };
  /** The organization and user the active filter is stored under; null until credentials name an org. */
  filterScope: { organizationId: string; userId: string } | null;

  viewMode: "grid" | "list";

  /** 0..3 = small, medium, large, xlarge. */
  iconSize: number;

  isDetailsPanelOpen: boolean;
  detailsPanelTab: DetailsPanelTab;

  fileVersions: Record<string, SerializedFileVersion[]>;
  fileVersionsLoading: boolean;

  sidebarOpen: boolean;

  myStorageUsage: {
    usedBytes: number;
    quotaBytes: number | null;
    usagePercent: number;
    fileCount: number;
    loading: boolean;
  };
}

const persistedViewSettings = loadFilesViewSettings();

const initialState: FilesState = {
  filesById: {},
  lists: {},
  activeListKey: null,
  lastTouched: {},
  touchClock: 0,
  deletedFileIds: [],
  currentFileId: null,
  isSelectMode: false,
  selectedFileIds: [],
  selectedFolderIds: [],
  lastSelectedId: null,
  lastSelectedType: null,
  loadingFileId: null,
  savingFile: false,
  error: null,
  filters: {
    searchQuery: "",
    sortBy: persistedViewSettings.sortBy,
    sortOrder: persistedViewSettings.sortOrder,
    showDeleted: false,
    folderId: null,
    viewScope: "all",
  },
  activeFilter: noActiveFilter(),
  filterScope: null,
  viewMode: persistedViewSettings.viewMode,
  iconSize: persistedViewSettings.iconSize,
  isDetailsPanelOpen: false,
  detailsPanelTab: "info",
  fileVersions: {},
  fileVersionsLoading: false,
  sidebarOpen: true,
  myStorageUsage: {
    usedBytes: 0,
    quotaBytes: null,
    usagePercent: 0,
    fileCount: 0,
    loading: false,
  },
};

/** State only: the stored filter belongs to the organization left behind and waits for a return. */
export function resetFilesScope(state: FilesState): FilesState {
  return {
    ...initialState,
    viewMode: state.viewMode,
    iconSize: state.iconSize,
    sidebarOpen: state.sidebarOpen,
    filters: {
      ...initialState.filters,
      sortBy: state.filters.sortBy,
      sortOrder: state.filters.sortOrder,
    },
  };
}

function enterFilterScope(
  state: FilesState,
  payload: { user: { id: string }; organizationId?: string },
): void {
  const organizationId = payload.organizationId || null;
  const userId = payload.user.id;
  if (
    state.filterScope?.organizationId === organizationId &&
    state.filterScope?.userId === userId
  ) {
    return;
  }
  state.filterScope = organizationId ? { organizationId, userId } : null;
  state.activeFilter = state.filterScope ? loadActiveFilter(state.filterScope) : noActiveFilter();
}

export const filesSlice = createSlice({
  name: "files",
  initialState,
  reducers: {
    setFile: (state, action: PayloadAction<SerializedFile>) => {
      cacheFiles(state, [action.payload]);
    },

    /** A known file changed in place, such as a new version; lists it may now sort or filter differently go stale. */
    cacheEditedFile: (state, action: PayloadAction<SerializedFile>) => {
      invalidateListsForEdit(state, state.filesById[action.payload.id], action.payload);
      cacheFiles(state, [action.payload]);
    },

    /** A finished upload joins the lists it plainly belongs to; lists that cannot place it go stale. */
    addUploadedFile: (
      state,
      action: PayloadAction<{ file: SerializedFile; userId: string | null }>,
    ) => {
      placeFile(state, action.payload.file, action.payload.userId, true);
    },

    /** Revocation path: the row leaves the cache, every list and the selection. */
    removeFile: (state, action: PayloadAction<string>) => {
      dropFile(state, action.payload);
      state.selectedFileIds = state.selectedFileIds.filter((id) => id !== action.payload);
      if (state.currentFileId === action.payload) {
        state.currentFileId = null;
      }
    },

    setActiveFileList: (state, action: PayloadAction<{ key: string; now: number }>) => {
      const { key, now } = action.payload;
      const previous = state.activeListKey ? state.lists[state.activeListKey] : undefined;
      if (previous && state.activeListKey !== key) previous.lastAccessed = now;
      state.activeListKey = key;
      const list = state.lists[key];
      if (list) list.lastAccessed = now;
    },

    /** The Files page unmounts: idle time for its list starts now, and nothing on screen pins it any more. */
    leaveActiveFileList: (state, action: PayloadAction<number>) => {
      const list = state.activeListKey ? state.lists[state.activeListKey] : undefined;
      if (list) list.lastAccessed = action.payload;
      state.activeListKey = null;
    },

    /** Something changed that no loaded list can place; each refetches its first page on next use. */
    invalidateFileLists: (state) => {
      for (const list of Object.values(state.lists)) list.invalidated = true;
    },

    /** Written when a list's scroller goes away, not while it scrolls, so scrolling never re-renders the page. */
    setFileListScrollIndex: (state, action: PayloadAction<{ key: string; index: number }>) => {
      const list = state.lists[action.payload.key];
      if (list) list.scrollIndex = Math.max(0, action.payload.index);
    },

    setCurrentFile: (state, action: PayloadAction<string | null>) => {
      state.currentFileId = action.payload;
    },

    toggleSelectMode: (state) => {
      state.isSelectMode = !state.isSelectMode;
      if (!state.isSelectMode) {
        state.selectedFileIds = [];
        state.selectedFolderIds = [];
      }
    },

    setSelectMode: (state, action: PayloadAction<boolean>) => {
      state.isSelectMode = action.payload;
      if (!action.payload) {
        state.selectedFileIds = [];
        state.selectedFolderIds = [];
      }
    },

    toggleFileSelection: (state, action: PayloadAction<string>) => {
      const fileId = action.payload;
      const index = state.selectedFileIds.indexOf(fileId);
      if (index >= 0) {
        state.selectedFileIds.splice(index, 1);
      } else {
        state.selectedFileIds.push(fileId);
      }
      state.lastSelectedId = fileId;
      state.lastSelectedType = "file";
      if (state.selectedFileIds.length > 0 || state.selectedFolderIds.length > 0) {
        state.isSelectMode = true;
      }
    },

    toggleFolderSelection: (state, action: PayloadAction<string>) => {
      const folderId = action.payload;
      const index = state.selectedFolderIds.indexOf(folderId);
      if (index >= 0) {
        state.selectedFolderIds.splice(index, 1);
      } else {
        state.selectedFolderIds.push(folderId);
      }
      state.lastSelectedId = folderId;
      state.lastSelectedType = "folder";
      if (state.selectedFileIds.length > 0 || state.selectedFolderIds.length > 0) {
        state.isSelectMode = true;
      }
    },

    selectFileRange: (state, action: PayloadAction<{ fileIds: string[]; anchorId: string }>) => {
      const { fileIds, anchorId } = action.payload;
      const newSelection = new Set(state.selectedFileIds);
      fileIds.forEach((id) => newSelection.add(id));
      state.selectedFileIds = Array.from(newSelection);
      state.lastSelectedId = anchorId;
      state.lastSelectedType = "file";
      state.isSelectMode = true;
    },

    selectFolderRange: (
      state,
      action: PayloadAction<{ folderIds: string[]; anchorId: string }>,
    ) => {
      const { folderIds, anchorId } = action.payload;
      const newSelection = new Set(state.selectedFolderIds);
      folderIds.forEach((id) => newSelection.add(id));
      state.selectedFolderIds = Array.from(newSelection);
      state.lastSelectedId = anchorId;
      state.lastSelectedType = "folder";
      state.isSelectMode = true;
    },

    selectFiles: (state, action: PayloadAction<string[]>) => {
      state.selectedFileIds = action.payload;
      if (action.payload.length > 0) {
        state.isSelectMode = true;
      }
    },

    selectAllFiles: (state, action: PayloadAction<string[]>) => {
      state.selectedFileIds = action.payload;
      state.isSelectMode = true;
    },

    selectAllFolders: (state, action: PayloadAction<string[]>) => {
      state.selectedFolderIds = action.payload;
      state.isSelectMode = true;
    },

    selectAll: (state, action: PayloadAction<{ fileIds: string[]; folderIds: string[] }>) => {
      state.selectedFileIds = action.payload.fileIds;
      state.selectedFolderIds = action.payload.folderIds;
      state.isSelectMode = true;
    },

    clearSelection: (state) => {
      state.selectedFileIds = [];
      state.selectedFolderIds = [];
      state.lastSelectedId = null;
      state.lastSelectedType = null;
    },

    exitSelectMode: (state) => {
      state.isSelectMode = false;
      state.selectedFileIds = [];
      state.selectedFolderIds = [];
      state.lastSelectedId = null;
      state.lastSelectedType = null;
    },

    setLoadingFileId: (state, action: PayloadAction<string | null>) => {
      state.loadingFileId = action.payload;
    },

    setError: (state, action: PayloadAction<string | null>) => {
      state.error = action.payload;
    },

    clearError: (state) => {
      state.error = null;
    },

    setSearchQuery: (state, action: PayloadAction<string>) => {
      state.filters.searchQuery = action.payload;
    },

    setSortBy: (state, action: PayloadAction<FilesSortBy>) => {
      state.filters.sortBy = action.payload;
      persistViewState(state);
    },

    setSortOrder: (state, action: PayloadAction<FilesSortOrder>) => {
      state.filters.sortOrder = action.payload;
      persistViewState(state);
    },

    setShowDeleted: (state, action: PayloadAction<boolean>) => {
      state.filters.showDeleted = action.payload;
    },

    setFolderId: (state, action: PayloadAction<string | null>) => {
      state.filters.folderId = action.payload;
    },

    setViewScope: (state, action: PayloadAction<FilesViewScope>) => {
      state.filters.viewScope = action.payload;
      state.filters.folderId = null;
    },

    setActiveFilter: (
      state,
      action: PayloadAction<{ id: string; name: string; criteria: SerializedFilterCriteria }>,
    ) => {
      state.activeFilter = {
        id: action.payload.id,
        name: action.payload.name,
        criteria: action.payload.criteria,
      };
      persistActiveFilter(state);
    },

    clearActiveFilter: (state) => {
      state.activeFilter = noActiveFilter();
      persistActiveFilter(state);
    },

    setViewMode: (state, action: PayloadAction<"grid" | "list">) => {
      state.viewMode = action.payload;
      persistViewState(state);
    },

    setIconSize: (state, action: PayloadAction<number>) => {
      state.iconSize = Math.max(0, Math.min(3, action.payload));
      persistViewState(state);
    },

    toggleDetailsPanel: (state) => {
      state.isDetailsPanelOpen = !state.isDetailsPanelOpen;
    },

    setDetailsPanelOpen: (state, action: PayloadAction<boolean>) => {
      state.isDetailsPanelOpen = action.payload;
    },

    setDetailsPanelTab: (state, action: PayloadAction<DetailsPanelTab>) => {
      state.detailsPanelTab = action.payload;
    },

    toggleSidebar: (state) => {
      state.sidebarOpen = !state.sidebarOpen;
    },

    setMyStorageUsage: (
      state,
      action: PayloadAction<{
        usedBytes: number;
        quotaBytes: number | null;
        usagePercent: number;
        fileCount: number;
      }>,
    ) => {
      state.myStorageUsage = {
        ...action.payload,
        loading: false,
      };
    },

    setMyStorageUsageLoading: (state, action: PayloadAction<boolean>) => {
      state.myStorageUsage.loading = action.payload;
    },

    clearFiles: (state) => {
      state.filesById = {};
      state.lists = {};
      state.activeListKey = null;
      state.lastTouched = {};
      state.deletedFileIds = [];
      state.currentFileId = null;
      state.isSelectMode = false;
      state.selectedFileIds = [];
      state.selectedFolderIds = [];
      state.fileVersions = {};
    },
  },
  extraReducers: (builder) => {
    // Credentials name the tab's organization; the filter saved there loads when it changes.
    builder
      .addCase(setCredentials, (state, action) => enterFilterScope(state, action.payload))
      .addCase(rehydrateComplete, (state, action) => {
        if (action.payload.organizationId) enterFilterScope(state, action.payload);
      });

    // A response writes its list only while it is that list's latest request, so a page that a
    // newer first page or a scope reset has overtaken is dropped. Eviction spares a list in flight.
    builder
      .addCase(fetchFilesPage.pending, (state, action) => {
        const { params, cursor } = action.meta.arg;
        const key = fileListKey(params);
        const list = state.lists[key];
        if (list) {
          list.status = cursor === undefined ? "loading" : "loadingMore";
          list.error = null;
          list.failedPage = null;
          list.requestId = action.meta.requestId;
          return;
        }
        state.lists[key] = {
          params,
          ids: [],
          nextCursor: null,
          totalCount: null,
          totalCountCapped: false,
          status: "loading",
          error: null,
          failedPage: null,
          lastAccessed: 0,
          invalidated: false,
          requestId: action.meta.requestId,
          scrollIndex: 0,
        };
      })
      .addCase(fetchFilesPage.fulfilled, (state, action) => {
        const key = fileListKey(action.meta.arg.params);
        const list = state.lists[key];
        if (!list || list.requestId !== action.meta.requestId) return;
        const { files, nextCursor, totalCount, totalCountCapped, fetchedAt } = action.payload;
        const ids = files.map((file) => file.id);
        if (action.meta.arg.cursor === undefined) {
          // A row that moved while a refresh walked its pages can come back twice.
          list.ids = [...new Set(ids)];
          list.totalCount = totalCount ?? ids.length;
          list.totalCountCapped = totalCountCapped;
          list.invalidated = false;
          // A shown list keeps its live position and writes it back when it is left.
          list.scrollIndex = 0;
        } else {
          const loaded = new Set(list.ids);
          for (const id of ids) if (!loaded.has(id)) list.ids.push(id);
        }
        list.nextCursor = nextCursor;
        list.status = "succeeded";
        list.error = null;
        list.requestId = null;
        list.lastAccessed = fetchedAt;
        cacheFiles(state, files, key);
      })
      .addCase(fetchFilesPage.rejected, (state, action) => {
        const list = state.lists[fileListKey(action.meta.arg.params)];
        if (!list || list.requestId !== action.meta.requestId) return;
        list.status = "failed";
        list.error = action.payload ?? action.error.message ?? "Failed to fetch files";
        list.failedPage = action.meta.arg.cursor === undefined ? "first" : "next";
        list.requestId = null;
      });

    // A move can take rows out of any list and into any other.
    builder.addCase(moveItems.fulfilled, (state) => {
      for (const list of Object.values(state.lists)) list.invalidated = true;
    });

    // The subtree's files went to the trash with it; only lists that can show them are affected.
    builder.addCase(deleteFolder.fulfilled, (state, action) => {
      invalidateFolderLists(state, action.payload.subtreeFolderIds);
    });

    builder
      .addCase(fetchFile.pending, (state, action) => {
        state.loadingFileId = action.meta.arg;
      })
      .addCase(fetchFile.fulfilled, (state, action) => {
        state.loadingFileId = null;
        cacheFiles(state, [action.payload]);
      })
      .addCase(fetchFile.rejected, (state, action) => {
        state.loadingFileId = null;
        state.error = action.payload ?? "Failed to fetch file";
      });

    builder
      .addCase(updateFile.pending, (state) => {
        state.savingFile = true;
      })
      .addCase(updateFile.fulfilled, (state, action) => {
        state.savingFile = false;
        invalidateListsForEdit(state, state.filesById[action.payload.id], action.payload);
        cacheFiles(state, [action.payload]);
      })
      .addCase(updateFile.rejected, (state, action) => {
        state.savingFile = false;
        state.error = action.payload ?? "Failed to update file";
      });

    builder.addCase(deleteFile.fulfilled, (state, action) => {
      const { fileId, permanent } = action.payload;
      if (permanent) {
        dropFile(state, fileId);
      } else {
        const file = state.filesById[fileId];
        if (file) {
          file.isDeleted = true;
          state.deletedFileIds.push(fileId);
        }
        // Lists never show trashed rows.
        removeFromLists(state, fileId);
      }
      if (state.currentFileId === fileId) {
        state.currentFileId = null;
      }
      state.selectedFileIds = state.selectedFileIds.filter((id) => id !== fileId);
    });

    // A restored row keeps its old dates, so lists that may hold it refetch rather than guess its place.
    builder.addCase(restoreFile.fulfilled, (state, action) => {
      placeFile(state, action.payload, null, false);
      state.deletedFileIds = state.deletedFileIds.filter((id) => id !== action.payload.id);
    });

    builder
      .addCase(fetchFileVersions.pending, (state) => {
        state.fileVersionsLoading = true;
      })
      .addCase(fetchFileVersions.fulfilled, (state, action) => {
        state.fileVersionsLoading = false;
        state.fileVersions[action.payload.fileId] = action.payload.versions;
      })
      .addCase(fetchFileVersions.rejected, (state) => {
        state.fileVersionsLoading = false;
      });

    builder.addCase(restoreFileVersion.fulfilled, (state, action) => {
      invalidateListsForEdit(state, state.filesById[action.payload.id], action.payload);
      cacheFiles(state, [action.payload]);
    });
  },
});

export const {
  setFile,
  cacheEditedFile,
  addUploadedFile,
  removeFile,
  setActiveFileList,
  leaveActiveFileList,
  invalidateFileLists,
  setFileListScrollIndex,
  setCurrentFile,
  toggleSelectMode,
  setSelectMode,
  toggleFileSelection,
  toggleFolderSelection,
  selectFileRange,
  selectFolderRange,
  selectFiles,
  selectAllFiles,
  selectAllFolders,
  selectAll,
  clearSelection,
  exitSelectMode,
  setLoadingFileId,
  setError,
  clearError,
  setSearchQuery,
  setSortBy,
  setSortOrder,
  setShowDeleted,
  setFolderId,
  setViewScope,
  setActiveFilter,
  clearActiveFilter,
  setViewMode,
  setIconSize,
  toggleDetailsPanel,
  setDetailsPanelOpen,
  setDetailsPanelTab,
  toggleSidebar,
  clearFiles,
  setMyStorageUsage,
  setMyStorageUsageLoading,
} = filesSlice.actions;

export const filesReducer = filesSlice.reducer;

export {
  fetchFilesPage,
  fetchFile,
  updateFile,
  deleteFile,
  restoreFile,
  fetchFileVersions,
  restoreFileVersion,
} from "@/features/files/store/filesThunks";
