import { useCallback, useMemo, useRef, useState } from "react";
import { File, FolderOpen, FolderPlus } from "@phosphor-icons/react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ActionMenu, ActionMenuItem } from "@/components/ui/action-menu";
import {
  clearActiveFilter,
  setCurrentFile,
  deleteFile,
  setFolderId,
} from "@/features/files/store/filesSlice";
import { openViewer } from "@/features/files/store/viewerSlice";
import { listFolderFiles, updateFile } from "@/features/files/store/filesThunks";
import { refreshStaleActiveFileList, retryFileList } from "@/features/files/store/fileListThunks";
import {
  setSelectedFolder,
  deleteFolder,
  updateFolder,
  fetchFilesTree,
} from "@/features/files/store/filesTreeSlice";
import { selectSubfoldersForCurrentFolder } from "@/features/files/store/selectors";
import { listRequestRefused, type FileList } from "@/features/files/store/fileLists";
import type { SerializedFile } from "@/features/files/store/filesThunks";
import type { SerializedTreeNode } from "@/features/files/store/filesTreeThunks";
import { useAccessPolicyDialog } from "@/features/permissions";
import { addBookmarksSafely, useBookmarkStatuses } from "@/features/bookmarks";
import { useFilesSelection } from "@/features/files/hooks/useFilesSelection";
import { ContentType, AccessMode } from "@uniffy/proto/common/v1/common_pb";
import { roleCanDelete, roleCanEdit } from "@/shared/utils/contentRoles";
import type { FileDownloadItem } from "@/features/files/utils/archiveDownload";
import {
  collectAllDownloadFiles,
  collectSubtreeFolderIds,
} from "@/features/files/utils/folderDownload";
import { MoveDialog } from "@/features/files/components/list/MoveDialog";
import { ICON_SIZE_CONFIG } from "@/features/files/components/list/constants";
import { FilesListSkeleton } from "@/features/files/components/list/FilesListSkeleton";
import { FilesToolbar } from "@/features/files/components/list/FilesToolbar";
import { FolderBreadcrumb } from "@/features/files/components/list/FolderBreadcrumb";
import { FilesEmptyState } from "@/features/files/components/list/FilesEmptyState";
import { FilesListView } from "@/features/files/components/list/FilesListView";
import { FilesGridView } from "@/features/files/components/list/FilesGridView";
import type {
  FileItemActions,
  FilesItemsContext,
  FolderItemActions,
} from "@/features/files/components/list/FilesViewItems";

function findFolderNode(nodes: SerializedTreeNode[], folderId: string): SerializedTreeNode | null {
  for (const node of nodes) {
    if (node.id === folderId) return node;
    if (node.children) {
      const found = findFolderNode(node.children, folderId);
      if (found) return found;
    }
  }
  return null;
}

type PendingDelete =
  | { kind: "file"; id: string; name: string }
  | { kind: "folder"; id: string; name: string }
  | { kind: "bulk"; fileIds: string[]; folderIds: string[] };

interface MoveTarget {
  fileIds: string[];
  folderIds: string[];
  itemName?: string;
  accessMode?: AccessMode;
  folderId?: string | null;
}

interface FilesListProps {
  /** Key of the shown list; scroll position and paging belong to it. */
  listKey: string;
  list: FileList | undefined;
  /** Loaded rows of the shown list, already scoped, filtered and sorted by the server. */
  files: SerializedFile[];
  loading?: boolean;
  onDownload?: (fileId: string) => void;
  onBulkDownload?: (items: FileDownloadItem[]) => Promise<void>;
  onUpload?: () => void;
  onUploadFolder?: () => void;
  onCreateFolder?: () => Promise<string | undefined> | string | undefined | void;
  onToggleSidebar?: () => void;
  folderTree?: {
    personal: SerializedTreeNode[];
    shared: SerializedTreeNode[];
    organization: SerializedTreeNode[];
  };
}

export function FilesList({
  listKey,
  list,
  files,
  loading,
  onDownload,
  onBulkDownload,
  onUpload,
  onUploadFolder,
  onCreateFolder,
  onToggleSidebar,
  folderTree,
}: FilesListProps) {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const currentFileId = useAppSelector((state) => state.files.currentFileId);
  const filesById = useAppSelector((state) => state.files.filesById);
  const viewMode = useAppSelector((state) => state.files.viewMode);
  const iconSize = useAppSelector((state) => state.files.iconSize);
  const viewScope = useAppSelector((state) => state.files.filters.viewScope);
  const isSelectMode = useAppSelector((state) => state.files.isSelectMode);
  const userId = useAppSelector((state) => state.auth.user?.id);
  const currentFolderId = useAppSelector((state) => state.files.filters.folderId);
  const hasActiveFilter = useAppSelector((state) => state.files.activeFilter.criteria !== null);
  const folders = useAppSelector((state) => state.filesTree.folders);
  const subfolders = useAppSelector(selectSubfoldersForCurrentFolder);

  const scopedSubfolders = useMemo(() => {
    if (viewScope === "all" || !userId) return subfolders;
    return subfolders.filter((f) => {
      if (viewScope === "organization") return f.accessMode === AccessMode.OPEN_TO_ORG;
      if (viewScope === "personal") return f.accessMode === AccessMode.OWNER_ONLY;
      return f.accessMode === AccessMode.EXPLICIT_MEMBERS;
    });
  }, [subfolders, viewScope, userId]);

  const {
    selectedFileIds,
    selectedFolderIds,
    selectedFiles,
    selectedFolders,
    selectedCount,
    allSelected,
    someSelected,
    toggleFile,
    toggleFolder,
    selectAll: selectAllLoaded,
    clear: clearSelected,
    exit: exitSelectMode,
  } = useFilesSelection(files, scopedSubfolders);

  const visibleBookmarkUrns = useMemo(
    () => [
      ...files.map((file) => `urn:uniffy:content:FILE:${file.id}`),
      ...scopedSubfolders.map((folder) => `urn:uniffy:content:FOLDER:${folder.id}`),
    ],
    [files, scopedSubfolders],
  );
  useBookmarkStatuses(visibleBookmarkUrns);

  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);
  const [pendingRenameFolderId, setPendingRenameFolderId] = useState<string | null>(null);
  const [bulkActionLoading, setBulkActionLoading] = useState(false);
  const [moveTarget, setMoveTarget] = useState<MoveTarget | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);

  const { openFor } = useAccessPolicyDialog();

  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      // Nothing can be created inside "Shared With Me".
      if (viewScope === "shared") return;
      setContextMenu({ x: e.clientX, y: e.clientY });
    },
    [viewScope],
  );

  const handleCreateFolderClick = useCallback(async () => {
    if (!onCreateFolder) return;
    const result = await onCreateFolder();
    if (result) setPendingRenameFolderId(result);
  }, [onCreateFolder]);

  const navigateToFolder = useCallback(
    (folderId: string | null) => {
      dispatch(setSelectedFolder(folderId));
      dispatch(setFolderId(folderId));
      navigate(folderId ? `/files?folder=${folderId}` : "/files");
    },
    [dispatch, navigate],
  );

  const handleShareFile = useCallback(
    (fileId: string, filename: string) => {
      openFor(ContentType.FILE, fileId, filename);
    },
    [openFor],
  );

  const canDeleteFile = useCallback(
    (file: SerializedFile) => file.ownerId === userId || roleCanDelete(file.userRole),
    [userId],
  );

  // The backend stays the gate either way.
  const canModifyFolder = useCallback(
    (folderId: string) => {
      const folder = folders[folderId];
      if (!folder) return true;
      // Unknown owner (older cached rows): show the control and let the
      // backend gate, rather than hiding it from the actual owner.
      if (!folder.ownerId) return true;
      return !!userId && folder.ownerId === userId;
    },
    [folders, userId],
  );

  const fileActions = useMemo<FileItemActions>(
    () => ({
      // Single click selects for the details panel; double click opens the viewer.
      onSelect: (fileId) => dispatch(setCurrentFile(fileId)),
      onOpen: (fileId) => {
        dispatch(setCurrentFile(fileId));
        dispatch(openViewer({ fileId, playlist: files.map((f) => f.id) }));
      },
      onDelete: (fileId) => {
        const file = filesById[fileId];
        setPendingDelete({ kind: "file", id: fileId, name: file?.filename ?? "this file" });
      },
      onDownload: (fileId) => onDownload?.(fileId),
      onShare: handleShareFile,
      // An edit can move the row under the list's sort or take it out of its filter.
      onRename: (fileId, newName) => {
        void dispatch(updateFile({ fileId, filename: newName })).then(() =>
          dispatch(refreshStaleActiveFileList()),
        );
      },
      onUpdateTags: (fileId, tagIds) => {
        void dispatch(updateFile({ fileId, tagIds })).then(() =>
          dispatch(refreshStaleActiveFileList()),
        );
      },
      onMove: (fileId) => {
        const file = filesById[fileId];
        if (!file) return;
        setMoveTarget({
          fileIds: [fileId],
          folderIds: [],
          itemName: file.filename,
          accessMode: file.accessMode as AccessMode,
          folderId: file.folderId ?? null,
        });
      },
      onToggleCheck: toggleFile,
      canShare: (file) => file.ownerId === userId,
      canDelete: canDeleteFile,
      canEdit: (file) => file.ownerId === userId || roleCanEdit(file.userRole),
    }),
    [dispatch, files, filesById, onDownload, handleShareFile, toggleFile, userId, canDeleteFile],
  );

  // Only loaded pages are cached, so a folder archive lists its whole subtree from the server.
  // That can take a while on a deep subtree: a toast says so, and a repeat click waits for it.
  const folderListingRef = useRef(false);
  const resolveFolderDownload = useCallback(
    async (fileIds: string[], folderIds: string[]): Promise<FileDownloadItem[] | null> => {
      if (!folderTree || folderListingRef.current) return null;
      folderListingRef.current = true;
      const preparing = toast.loading("Preparing download...");
      try {
        const listed = await dispatch(
          listFolderFiles(collectSubtreeFolderIds(folderIds, folderTree)),
        );
        if (!listFolderFiles.fulfilled.match(listed)) return null;
        const selected = fileIds.flatMap((id) => {
          const file = filesById[id];
          return file ? [{ id: file.id, filename: file.filename, folderId: file.folderId }] : [];
        });
        return collectAllDownloadFiles(fileIds, folderIds, folderTree, [
          ...selected,
          ...listed.payload,
        ]);
      } finally {
        toast.dismiss(preparing);
        folderListingRef.current = false;
      }
    },
    // The deps below ARE read in the body; oxlint's memo analysis misses reads
    // inside try/finally blocks and object-literal call arguments.
    // eslint-disable-next-line react/react-compiler
    [dispatch, folderTree, filesById],
  );

  const folderActions = useMemo<FolderItemActions>(
    () => ({
      onOpen: navigateToFolder,
      onDelete: (folderId) => {
        const folder = folders[folderId];
        setPendingDelete({ kind: "folder", id: folderId, name: folder?.name ?? "this folder" });
      },
      onDownload: (folderId) => {
        if (!onBulkDownload || !folderTree) return;
        void resolveFolderDownload([], [folderId]).then((items) => {
          if (items && items.length > 0) return onBulkDownload(items);
        });
      },
      onShare: (folderId, name) => openFor(ContentType.FOLDER, folderId, name),
      onRename: (folderId, newName) => {
        void dispatch(updateFolder({ folderId, name: newName }));
      },
      onMove: (folderId) => {
        const folder = folderTree
          ? findFolderNode(folderTree.personal, folderId) ||
            findFolderNode(folderTree.organization, folderId) ||
            findFolderNode(folderTree.shared, folderId)
          : null;
        if (!folder) return;
        setMoveTarget({
          fileIds: [],
          folderIds: [folderId],
          itemName: folder.name,
          accessMode: folder.accessMode as AccessMode,
          folderId: folder.parentId ?? null,
        });
      },
      onToggleCheck: toggleFolder,
      canModify: canModifyFolder,
      onAutoRenameResolved: () => setPendingRenameFolderId(null),
    }),
    [
      navigateToFolder,
      folders,
      onBulkDownload,
      folderTree,
      resolveFolderDownload,
      openFor,
      dispatch,
      toggleFolder,
      canModifyFolder,
    ],
  );

  const itemsContext = useMemo<FilesItemsContext>(
    () => ({
      folders: scopedSubfolders,
      viewScope,
      sizeConfig: ICON_SIZE_CONFIG[iconSize as keyof typeof ICON_SIZE_CONFIG],
      isSelectMode,
      selectedFiles: selectedFiles,
      selectedFolders: selectedFolders,
      currentFileId,
      pendingRenameFolderId,
      fileActions,
      folderActions,
    }),
    [
      scopedSubfolders,
      viewScope,
      iconSize,
      isSelectMode,
      selectedFiles,
      selectedFolders,
      currentFileId,
      pendingRenameFolderId,
      fileActions,
      folderActions,
    ],
  );

  const executeBulkDelete = useCallback(
    async (fileIds: string[], folderIds: string[]) => {
      setBulkActionLoading(true);
      try {
        for (const folderId of folderIds) {
          await dispatch(deleteFolder({ folderId, recursive: true }));
        }
        for (const fileId of fileIds) {
          await dispatch(deleteFile({ fileId }));
        }
        clearSelected();
        dispatch(fetchFilesTree());
        void dispatch(refreshStaleActiveFileList());
      } finally {
        setBulkActionLoading(false);
      }
    },
    // The deps below ARE read in the body; oxlint's memo analysis misses reads
    // inside try/finally blocks and object-literal call arguments.
    // eslint-disable-next-line react/react-compiler
    [dispatch, clearSelected],
  );

  const handleBulkDelete = useCallback(() => {
    if (selectedCount === 0) return;
    setPendingDelete({
      kind: "bulk",
      fileIds: [...selectedFileIds],
      folderIds: [...selectedFolderIds],
    });
  }, [selectedFileIds, selectedFolderIds, selectedCount]);

  const handleBulkDownload = useCallback(async () => {
    if (selectedFileIds.length === 0 && selectedFolderIds.length === 0) return;

    if (!onBulkDownload) {
      // Without an archive path only the selected files download, one by one.
      selectedFileIds.forEach((fileId) => onDownload?.(fileId));
      return;
    }
    setBulkActionLoading(true);
    try {
      let downloadItems: FileDownloadItem[];
      if (selectedFolderIds.length > 0 && folderTree) {
        const filesWithPaths = await resolveFolderDownload(selectedFileIds, selectedFolderIds);
        if (!filesWithPaths) return;
        downloadItems = filesWithPaths;
      } else {
        downloadItems = selectedFileIds.map((id) => ({ fileId: id }));
      }
      if (downloadItems.length > 0) {
        await onBulkDownload(downloadItems);
      }
    } finally {
      setBulkActionLoading(false);
    }
  }, [
    selectedFileIds,
    selectedFolderIds,
    onBulkDownload,
    onDownload,
    // The deps below ARE read in the body; oxlint's memo analysis misses reads
    // inside try/finally blocks and object-literal call arguments.
    // eslint-disable-next-line react/react-compiler
    folderTree,
    resolveFolderDownload,
  ]);

  const handleBulkBookmark = useCallback(async () => {
    if (selectedFileIds.length === 0) return;
    setBulkActionLoading(true);
    try {
      const urns = selectedFileIds.map((fileId) => `urn:uniffy:content:FILE:${fileId}`);
      await dispatch(addBookmarksSafely(urns));
    } finally {
      setBulkActionLoading(false);
    }
    // The deps below ARE read in the body; oxlint's memo analysis misses reads
    // inside try/finally blocks and object-literal call arguments.
    // eslint-disable-next-line react/react-compiler
  }, [dispatch, selectedFileIds]);

  const handleBulkMove = useCallback(() => {
    setMoveTarget({ fileIds: [...selectedFileIds], folderIds: [...selectedFolderIds] });
  }, [selectedFileIds, selectedFolderIds]);

  const handleCloseMoveDialog = useCallback(() => {
    setMoveTarget(null);
    clearSelected();
  }, [clearSelected]);

  const bulkDeleteAllowed = useMemo(
    () =>
      selectedFileIds.every((id) => {
        const file = filesById[id];
        return !file || canDeleteFile(file);
      }) && selectedFolderIds.every((id) => canModifyFolder(id)),
    [selectedFileIds, selectedFolderIds, filesById, canDeleteFile, canModifyFolder],
  );

  const handleRetry = useCallback(() => {
    void dispatch(retryFileList(listKey));
  }, [dispatch, listKey]);

  const handleClearFilter = useCallback(() => {
    dispatch(clearActiveFilter());
  }, [dispatch]);

  const confirmDelete = useCallback(async () => {
    if (!pendingDelete) return;
    setDeleteLoading(true);
    try {
      if (pendingDelete.kind === "file") {
        await dispatch(deleteFile({ fileId: pendingDelete.id }));
      } else if (pendingDelete.kind === "folder") {
        await dispatch(deleteFolder({ folderId: pendingDelete.id, recursive: true }));
        void dispatch(refreshStaleActiveFileList());
      } else {
        await executeBulkDelete(pendingDelete.fileIds, pendingDelete.folderIds);
      }
      if (pendingDelete.kind !== "bulk") dispatch(fetchFilesTree());
      setPendingDelete(null);
    } finally {
      setDeleteLoading(false);
    }
    // The deps below ARE read in the body; oxlint's memo analysis misses reads
    // inside try/finally blocks and object-literal call arguments.
    // eslint-disable-next-line react/react-compiler
  }, [dispatch, pendingDelete, executeBulkDelete]);

  if (loading) {
    return <FilesListSkeleton viewMode={viewMode} />;
  }

  // The server counts the whole list; only some of it may be loaded.
  const fileCount = Math.max(list?.totalCount ?? 0, files.length);
  const firstPageFailed = list?.status === "failed" && files.length === 0;
  const isEmpty = files.length === 0 && scopedSubfolders.length === 0;
  const deleteCount =
    pendingDelete?.kind === "bulk"
      ? pendingDelete.folderIds.length + pendingDelete.fileIds.length
      : 0;

  return (
    <div className="flex flex-col h-full" onContextMenu={handleContextMenu}>
      <FilesToolbar
        folderCount={scopedSubfolders.length}
        fileCount={fileCount}
        fileCountCapped={!!list?.totalCountCapped}
        loadedItemCount={files.length + scopedSubfolders.length}
        selectedCount={selectedCount}
        selectedFileCount={selectedFileIds.length}
        allSelected={allSelected}
        someSelected={someSelected}
        onSelectAll={selectAllLoaded}
        onClearSelection={clearSelected}
        onExitSelectMode={exitSelectMode}
        bulkLoading={bulkActionLoading}
        bulkDeleteAllowed={bulkDeleteAllowed}
        onBulkBookmark={handleBulkBookmark}
        onBulkMove={handleBulkMove}
        onBulkDownload={onBulkDownload || onDownload ? handleBulkDownload : undefined}
        onBulkDelete={handleBulkDelete}
        onShareFile={handleShareFile}
        onToggleSidebar={onToggleSidebar}
      />

      <FolderBreadcrumb
        folders={folders}
        currentFolderId={currentFolderId}
        onNavigate={navigateToFolder}
      />

      {contextMenu && (
        <ActionMenu
          open
          position={contextMenu}
          onClose={() => setContextMenu(null)}
          label="Folder actions"
        >
          <>
            {onUpload && (
              <ActionMenuItem
                onClick={() => {
                  onUpload();
                  setContextMenu(null);
                }}
              >
                <File size={16} weight="duotone" className="text-primary" />
                Upload Files
              </ActionMenuItem>
            )}
            {onUploadFolder && (
              <ActionMenuItem
                onClick={() => {
                  onUploadFolder();
                  setContextMenu(null);
                }}
              >
                <FolderOpen size={16} weight="duotone" className="text-primary" />
                Upload Folder
              </ActionMenuItem>
            )}
            {onCreateFolder && (
              <ActionMenuItem
                onClick={() => {
                  setContextMenu(null);
                  void handleCreateFolderClick();
                }}
              >
                <FolderPlus size={16} className="text-primary" />
                New Folder
              </ActionMenuItem>
            )}
          </>
        </ActionMenu>
      )}

      {isEmpty ? (
        <FilesEmptyState
          viewScope={viewScope}
          onRetry={firstPageFailed ? handleRetry : undefined}
          refused={firstPageFailed && listRequestRefused(list)}
          onClearFilter={hasActiveFilter ? handleClearFilter : undefined}
          onUpload={onUpload}
          onUploadFolder={onUploadFolder}
        />
      ) : viewMode === "grid" ? (
        <FilesGridView listKey={listKey} list={list} files={files} context={itemsContext} />
      ) : (
        <FilesListView listKey={listKey} list={list} files={files} context={itemsContext} />
      )}

      <MoveDialog
        isOpen={moveTarget !== null}
        onClose={handleCloseMoveDialog}
        fileIds={moveTarget?.fileIds ?? []}
        folderIds={moveTarget?.folderIds ?? []}
        currentAccessMode={moveTarget?.accessMode}
        currentFolderId={moveTarget?.folderId}
        itemName={moveTarget?.itemName}
      />

      <ConfirmDialog
        isOpen={pendingDelete !== null}
        onClose={() => {
          if (!deleteLoading) setPendingDelete(null);
        }}
        onConfirm={confirmDelete}
        title={
          pendingDelete?.kind === "folder"
            ? "Delete folder?"
            : pendingDelete?.kind === "bulk"
              ? "Delete selected items?"
              : "Delete file?"
        }
        message={
          pendingDelete?.kind === "folder"
            ? `"${pendingDelete.name}" and everything inside it will be moved to the trash.`
            : pendingDelete?.kind === "bulk"
              ? `${deleteCount} item${deleteCount === 1 ? "" : "s"} will be moved to the trash. Folders will be deleted recursively.`
              : `"${pendingDelete?.name ?? "This file"}" will be moved to the trash.`
        }
        confirmLabel="Delete"
        variant="danger"
        loading={deleteLoading}
      />
    </div>
  );
}
