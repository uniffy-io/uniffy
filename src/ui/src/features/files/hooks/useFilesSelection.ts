import { useCallback, useMemo } from "react";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
import {
  clearSelection,
  exitSelectMode,
  selectAll,
  selectFileRange,
  selectFolderRange,
  toggleFileSelection,
  toggleFolderSelection,
} from "@/features/files/store/filesSlice";

interface Identified {
  id: string;
}

function rangeBetween<T extends Identified>(items: T[], fromId: string, toId: string): string[] {
  const start = items.findIndex((item) => item.id === fromId);
  const end = items.findIndex((item) => item.id === toId);
  if (start === -1 || end === -1) return [];
  return items.slice(Math.min(start, end), Math.max(start, end) + 1).map((item) => item.id);
}

/**
 * Selection over what the list has loaded. Shift ranges and select all only reach loaded rows;
 * rows the server still holds join once a page brings them.
 */
export function useFilesSelection(files: Identified[], folders: Identified[]) {
  const dispatch = useAppDispatch();
  const selectedFileIds = useAppSelector((state) => state.files.selectedFileIds);
  const selectedFolderIds = useAppSelector((state) => state.files.selectedFolderIds);
  const lastSelectedId = useAppSelector((state) => state.files.lastSelectedId);
  const lastSelectedType = useAppSelector((state) => state.files.lastSelectedType);

  const selectedFiles = useMemo(() => new Set(selectedFileIds), [selectedFileIds]);
  const selectedFolders = useMemo(() => new Set(selectedFolderIds), [selectedFolderIds]);

  const toggleFile = useCallback(
    (fileId: string, shiftKey: boolean) => {
      if (shiftKey && lastSelectedType === "file" && lastSelectedId && lastSelectedId !== fileId) {
        const range = rangeBetween(files, lastSelectedId, fileId);
        if (range.length > 0) {
          dispatch(selectFileRange({ fileIds: range, anchorId: fileId }));
          return;
        }
      }
      dispatch(toggleFileSelection(fileId));
    },
    [dispatch, files, lastSelectedId, lastSelectedType],
  );

  const toggleFolder = useCallback(
    (folderId: string, shiftKey: boolean) => {
      if (
        shiftKey &&
        lastSelectedType === "folder" &&
        lastSelectedId &&
        lastSelectedId !== folderId
      ) {
        const range = rangeBetween(folders, lastSelectedId, folderId);
        if (range.length > 0) {
          dispatch(selectFolderRange({ folderIds: range, anchorId: folderId }));
          return;
        }
      }
      dispatch(toggleFolderSelection(folderId));
    },
    [dispatch, folders, lastSelectedId, lastSelectedType],
  );

  const itemCount = files.length + folders.length;
  const selectedCount = selectedFileIds.length + selectedFolderIds.length;
  const allSelected = useMemo(
    () =>
      itemCount > 0 &&
      files.every((file) => selectedFiles.has(file.id)) &&
      folders.every((folder) => selectedFolders.has(folder.id)),
    [itemCount, files, folders, selectedFiles, selectedFolders],
  );

  const selectEverything = useCallback(() => {
    dispatch(
      selectAll({
        fileIds: files.map((file) => file.id),
        folderIds: folders.map((folder) => folder.id),
      }),
    );
  }, [dispatch, files, folders]);

  const clear = useCallback(() => {
    dispatch(clearSelection());
  }, [dispatch]);

  const exit = useCallback(() => {
    dispatch(exitSelectMode());
  }, [dispatch]);

  return {
    selectedFileIds,
    selectedFolderIds,
    selectedFiles,
    selectedFolders,
    selectedCount,
    allSelected,
    someSelected: selectedCount > 0 && !allSelected,
    toggleFile,
    toggleFolder,
    selectAll: selectEverything,
    clear,
    exit,
  };
}
