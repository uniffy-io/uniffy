import { createSelector } from "@reduxjs/toolkit";
import type { RootState } from "@/app/store";
import type { SerializedTreeNode } from "@/features/files/store/filesTreeThunks";
import type { SerializedFile } from "@/features/files/store/filesThunks";
import {
  fileListKey,
  RECENT_FILES_LIST,
  type FileList,
  type FileListParams,
} from "@/features/files/store/fileLists";

const RECENT_FILES_KEY = fileListKey(RECENT_FILES_LIST);
const NO_IDS: string[] = [];

const selectFilesById = (state: RootState) => state.files.filesById;
const selectCurrentFolderId = (state: RootState) => state.files.filters.folderId;
const selectViewScope = (state: RootState) => state.files.filters.viewScope;
const selectSortBy = (state: RootState) => state.files.filters.sortBy;
const selectSortOrder = (state: RootState) => state.files.filters.sortOrder;
const selectActiveFilterCriteria = (state: RootState) => state.files.activeFilter.criteria;
const selectFilesTreePersonal = (state: RootState) => state.filesTree.tree.personal;
const selectFilesTreeOrganization = (state: RootState) => state.filesTree.tree.organization;
const selectFilesTreeShared = (state: RootState) => state.filesTree.tree.shared;

function filesForIds(ids: string[], filesById: Record<string, SerializedFile>): SerializedFile[] {
  return ids.flatMap((id) => filesById[id] ?? []);
}

/**
 * The listing the Files page shows. An active filter keeps folder navigation and reads "all" as
 * the root; "Shared With Me" without a filter spans every folder.
 */
export const selectActiveFileListParams = createSelector(
  [
    selectCurrentFolderId,
    selectViewScope,
    selectSortBy,
    selectSortOrder,
    selectActiveFilterCriteria,
  ],
  (folderId, viewScope, sortBy, sortOrder, filter): FileListParams => {
    let listFolderId = folderId;
    if (filter) listFolderId = folderId === "all" ? null : folderId;
    else if (viewScope === "shared") listFolderId = "all";
    return { folderId: listFolderId, viewScope, sortBy, sortOrder, filter };
  },
);

export const selectActiveFileListKey = createSelector([selectActiveFileListParams], fileListKey);

export const selectActiveFileList = (state: RootState): FileList | undefined =>
  state.files.lists[selectActiveFileListKey(state)];

const selectActiveListIds = (state: RootState) => selectActiveFileList(state)?.ids ?? NO_IDS;

/** Loaded rows of the active list, in server order. */
export const selectActiveListFiles = createSelector(
  [selectActiveListIds, selectFilesById],
  filesForIds,
);

const selectRecentListIds = (state: RootState) =>
  state.files.lists[RECENT_FILES_KEY]?.ids ?? NO_IDS;

/** Most recently updated files across every folder, newest first. */
export const selectRecentFiles = createSelector(
  [selectRecentListIds, selectFilesById],
  filesForIds,
);

/** Rows already shown stay while the list refetches. */
export const selectRecentFilesLoading = (state: RootState): boolean => {
  const list = state.files.lists[RECENT_FILES_KEY];
  return !list || (list.status === "loading" && list.ids.length === 0);
};

/** The recent list is gone (evicted, or never loaded) or a change marked it stale. */
export const selectRecentFilesStale = (state: RootState): boolean => {
  const list = state.files.lists[RECENT_FILES_KEY];
  return !list || list.invalidated;
};

export const selectAllTreeNodes = createSelector(
  [selectFilesTreePersonal, selectFilesTreeOrganization, selectFilesTreeShared],
  (personal, organization, shared) => [...personal, ...organization, ...shared],
);

function findFoldersWithParent(
  nodes: SerializedTreeNode[],
  parentId: string | null,
): SerializedTreeNode[] {
  const result: SerializedTreeNode[] = [];

  for (const node of nodes) {
    if (node.isFolder) {
      const nodeParentId = node.parentId || null;
      if (nodeParentId === parentId) {
        result.push(node);
      }
      if (node.children) {
        result.push(...findFoldersWithParent(node.children, parentId));
      }
    }
  }

  return result;
}

export const selectSubfoldersForCurrentFolder = createSelector(
  [selectAllTreeNodes, selectCurrentFolderId, selectActiveFilterCriteria],
  (treeNodes, folderId, activeFilterCriteria) => {
    const parentId = activeFilterCriteria && folderId === "all" ? null : folderId;
    return findFoldersWithParent(treeNodes, parentId);
  },
);
