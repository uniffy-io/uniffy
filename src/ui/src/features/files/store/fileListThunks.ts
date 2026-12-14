import type { ThunkAction, UnknownAction } from "@reduxjs/toolkit";
import type { RootState } from "@/app/store";
import type { File } from "@uniffy/proto/files/v1/files_pb";
import {
  addUploadedFile,
  cacheEditedFile,
  setActiveFileList,
} from "@/features/files/store/filesSlice";
import { fetchFilesPage, fileToPlain, hydrateFileTags } from "@/features/files/store/filesThunks";
import {
  fileListKey,
  listIsFresh,
  listRequestRefused,
  type FileListParams,
} from "@/features/files/store/fileLists";

type FilesThunk<T = void> = ThunkAction<T, RootState, undefined, UnknownAction>;

// Uploads finish one by one; a burst the shown list cannot place refreshes it once.
const UPLOAD_REFRESH_DELAY_MS = 300;
let uploadRefreshTimer: ReturnType<typeof setTimeout> | null = null;

function activeFileList(state: RootState) {
  const { activeListKey, lists } = state.files;
  return activeListKey ? lists[activeListKey] : undefined;
}

/** Shows `params` on the Files page; its first page loads when the list is new, stale or idle too long. */
export function openFileList(params: FileListParams): FilesThunk<Promise<void>> {
  return async (dispatch, getState) => {
    const key = fileListKey(params);
    const now = Date.now();
    const fresh = listIsFresh(getState().files.lists[key], now);
    dispatch(setActiveFileList({ key, now }));
    if (!fresh) await dispatch(fetchFilesPage({ params }));
  };
}

/** Loads a list some surface reads without showing it on the Files page. */
export function ensureFileList(
  params: FileListParams,
  pageSize?: number,
): FilesThunk<Promise<void>> {
  return async (dispatch, getState) => {
    if (listIsFresh(getState().files.lists[fileListKey(params)], Date.now())) return;
    await dispatch(fetchFilesPage({ params, pageSize }));
  };
}

/**
 * Loads the page after the last one of `listKey`. Only a settled list continues: a page in
 * flight answers first, and a failed one waits for `retryFileList` instead of refiring on scroll.
 */
export function fetchNextFilesPage(listKey: string): FilesThunk<Promise<void>> {
  return async (dispatch, getState) => {
    const list = getState().files.lists[listKey];
    if (!list?.nextCursor || list.status !== "succeeded") return;
    await dispatch(fetchFilesPage({ params: list.params, cursor: list.nextCursor }));
  };
}

/**
 * Repeats whichever request of `listKey` failed. A cursor the server refused cannot continue, so
 * that list reloads from the top to the depth it had.
 */
export function retryFileList(listKey: string): FilesThunk<Promise<void>> {
  return async (dispatch, getState) => {
    const list = getState().files.lists[listKey];
    if (list?.status !== "failed") return;
    if (list.failedPage === "next" && listRequestRefused(list)) {
      await dispatch(refreshFileList(listKey));
      return;
    }
    const cursor = list.failedPage === "next" ? (list.nextCursor ?? undefined) : undefined;
    await dispatch(fetchFilesPage({ params: list.params, cursor }));
  };
}

/**
 * Refetches `listKey` from the top down to the depth already loaded, in one write, so a refresh
 * never shrinks the list under the reader and the scroll position holds.
 */
export function refreshFileList(listKey: string): FilesThunk<Promise<void>> {
  return async (dispatch, getState) => {
    const list = getState().files.lists[listKey];
    if (!list) return;
    await dispatch(fetchFilesPage({ params: list.params, depth: list.ids.length }));
  };
}

/** Refreshes the list the Files page shows, if it is mounted. */
export function refreshActiveFileList(): FilesThunk<Promise<void>> {
  return async (dispatch, getState) => {
    const key = getState().files.activeListKey;
    if (key) await dispatch(refreshFileList(key));
  };
}

/** Refreshes the shown list only when a change marked it stale. */
export function refreshStaleActiveFileList(): FilesThunk<Promise<void>> {
  return async (dispatch, getState) => {
    if (activeFileList(getState())?.invalidated) await dispatch(refreshActiveFileList());
  };
}

/** Projects a finished upload into the cache and into every loaded list it plainly belongs to. */
export function projectUploadedFile(file: File): FilesThunk {
  return (dispatch, getState) => {
    hydrateFileTags(file, dispatch);
    dispatch(
      addUploadedFile({ file: fileToPlain(file), userId: getState().auth.user?.id ?? null }),
    );
    if (!activeFileList(getState())?.invalidated) return;
    if (uploadRefreshTimer) clearTimeout(uploadRefreshTimer);
    uploadRefreshTimer = setTimeout(() => {
      uploadRefreshTimer = null;
      void dispatch(refreshStaleActiveFileList());
    }, UPLOAD_REFRESH_DELAY_MS);
  };
}

/**
 * Projects a new version of a known file. It keeps its id, its place in every count and its
 * created date, so it is never placed like an upload; lists it may now sort differently go stale.
 */
export function projectFileVersion(file: File): FilesThunk {
  return (dispatch) => {
    hydrateFileTags(file, dispatch);
    dispatch(cacheEditedFile(fileToPlain(file)));
    void dispatch(refreshStaleActiveFileList());
  };
}
