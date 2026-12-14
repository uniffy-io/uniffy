import { Button } from "@/components/ui/button";
import { FileCard } from "@/features/files/components/list/FileCard";
import { FolderCard } from "@/features/files/components/list/FolderCard";
import type { ICON_SIZE_CONFIG } from "@/features/files/components/list/constants";
import type { FileList, FilesViewScope } from "@/features/files/store/fileLists";
import type { SerializedFile } from "@/features/files/store/filesThunks";
import type { SerializedTreeNode } from "@/features/files/store/filesTreeThunks";

export type IconSizeConfig = (typeof ICON_SIZE_CONFIG)[keyof typeof ICON_SIZE_CONFIG];

export interface FileItemActions {
  onSelect: (fileId: string) => void;
  onOpen: (fileId: string) => void;
  onDelete: (fileId: string) => void;
  onDownload: (fileId: string) => void;
  onShare: (fileId: string, filename: string) => void;
  onRename: (fileId: string, newName: string) => void;
  onUpdateTags: (fileId: string, tagIds: string[]) => void;
  onMove: (fileId: string) => void;
  onToggleCheck: (fileId: string, shiftKey: boolean) => void;
  canShare: (file: SerializedFile) => boolean;
  canDelete: (file: SerializedFile) => boolean;
  canEdit: (file: SerializedFile) => boolean;
}

export interface FolderItemActions {
  onOpen: (folderId: string) => void;
  onDelete: (folderId: string) => void;
  onDownload: (folderId: string) => void;
  onShare: (folderId: string, name: string) => void;
  onRename: (folderId: string, newName: string) => void;
  onMove: (folderId: string) => void;
  onToggleCheck: (folderId: string, shiftKey: boolean) => void;
  canModify: (folderId: string) => boolean;
  onAutoRenameResolved: () => void;
}

/** What every row and the footer read; the scroller hands it to each of them. */
export interface FilesItemsContext {
  folders: SerializedTreeNode[];
  viewScope: FilesViewScope;
  sizeConfig: IconSizeConfig;
  isSelectMode: boolean;
  selectedFiles: ReadonlySet<string>;
  selectedFolders: ReadonlySet<string>;
  currentFileId: string | null;
  /** A folder just created opens in rename mode. */
  pendingRenameFolderId: string | null;
  fileActions: FileItemActions;
  folderActions: FolderItemActions;
}

export interface FilesPaging {
  status: FileList["status"] | null;
  failedPage: FileList["failedPage"];
  /** The server refused the request itself, so repeating the same first page cannot help. */
  refused: boolean;
  onRetry: () => void;
}

export interface FilesViewContext extends FilesItemsContext {
  paging: FilesPaging;
}

export function FileItem({
  file,
  context,
  viewMode,
}: {
  file: SerializedFile;
  context: FilesItemsContext;
  viewMode: "grid" | "list";
}) {
  const actions = context.fileActions;
  return (
    <FileCard
      file={file}
      isSelected={context.currentFileId === file.id}
      onSelect={actions.onSelect}
      onOpen={actions.onOpen}
      onDelete={actions.onDelete}
      onDownload={actions.onDownload}
      onShare={actions.onShare}
      onRename={actions.onRename}
      onUpdateTags={actions.onUpdateTags}
      onMove={actions.onMove}
      viewMode={viewMode}
      viewScope={context.viewScope}
      sizeConfig={viewMode === "grid" ? context.sizeConfig : undefined}
      isSelectMode={context.isSelectMode}
      isChecked={context.selectedFiles.has(file.id)}
      onToggleCheck={actions.onToggleCheck}
      canShare={actions.canShare(file)}
      canDelete={actions.canDelete(file)}
      canEdit={actions.canEdit(file)}
    />
  );
}

export function FolderItem({
  folder,
  context,
  viewMode,
}: {
  folder: SerializedTreeNode;
  context: FilesItemsContext;
  viewMode: "grid" | "list";
}) {
  const actions = context.folderActions;
  const canModify = actions.canModify(folder.id);
  return (
    <FolderCard
      folder={folder}
      onOpen={actions.onOpen}
      onDelete={actions.onDelete}
      onDownload={actions.onDownload}
      onShare={actions.onShare}
      onRename={actions.onRename}
      onMove={actions.onMove}
      viewMode={viewMode}
      viewScope={context.viewScope}
      sizeConfig={viewMode === "grid" ? context.sizeConfig : undefined}
      isSelectMode={context.isSelectMode}
      isChecked={context.selectedFolders.has(folder.id)}
      onToggleCheck={actions.onToggleCheck}
      canShare={canModify}
      canDelete={canModify}
      canEdit={canModify}
      autoRename={folder.id === context.pendingRenameFolderId}
      onAutoRenameResolved={actions.onAutoRenameResolved}
    />
  );
}

/** Below the last loaded row. One height in every state, so toggling it never moves the rows above. */
export function FilesPagingStatus({ paging }: { paging: FilesPaging }) {
  if (paging.status === "loadingMore") {
    return (
      <div
        role="status"
        className="flex h-12 items-center justify-center gap-2 text-xs text-muted-foreground"
      >
        <span className="h-4 w-4 animate-spin rounded-full border-2 border-muted-foreground border-t-transparent" />
        Loading more files
      </div>
    );
  }
  if (paging.status === "failed" && paging.refused && paging.failedPage === "first") {
    return (
      <div className="flex h-12 items-center justify-center text-xs text-muted-foreground">
        This view cannot be listed. Change the filter or open another folder.
      </div>
    );
  }
  if (paging.status === "failed") {
    return (
      <div className="flex h-12 items-center justify-center gap-2 text-xs text-muted-foreground">
        <span>
          {paging.failedPage === "next" ? "Could not load more files." : "Could not load files."}
        </span>
        <Button type="button" variant="outline" size="xs" onClick={paging.onRetry}>
          Retry
        </Button>
      </div>
    );
  }
  return <div className="h-12" />;
}
