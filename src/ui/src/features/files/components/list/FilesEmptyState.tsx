import { CloudArrowUp, Folder, FolderOpen, WarningCircle } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import type { FilesViewScope } from "@/features/files/store/fileLists";

interface FilesEmptyStateProps {
  viewScope: FilesViewScope;
  /** The first page failed, so the list is unknown rather than empty. */
  onRetry?: () => void;
  /** The server refused the listing itself; a retry cannot help, only another filter or folder. */
  refused?: boolean;
  /** Offered with a refused listing while a saved filter is applied. */
  onClearFilter?: () => void;
  onUpload?: () => void;
  onUploadFolder?: () => void;
}

export function FilesEmptyState({
  viewScope,
  onRetry,
  refused,
  onClearFilter,
  onUpload,
  onUploadFolder,
}: FilesEmptyStateProps) {
  if (refused) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground">
        <WarningCircle size={64} weight="duotone" className="mb-4 opacity-50" />
        <p className="text-lg font-medium">These files cannot be listed</p>
        <p className="text-sm mb-4 text-center max-w-sm">
          {onClearFilter
            ? "The applied filter cannot be used here, for example because it has too many tags. Edit or clear it to see files."
            : "Open another folder or view to see files."}
        </p>
        {onClearFilter && (
          <Button size="md" variant="outline" onClick={onClearFilter}>
            Clear filter
          </Button>
        )}
      </div>
    );
  }

  if (onRetry) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground">
        <WarningCircle size={64} weight="duotone" className="mb-4 opacity-50" />
        <p className="text-lg font-medium">Could not load files</p>
        <p className="text-sm mb-4">Check your connection and try again</p>
        <Button size="md" variant="outline" onClick={onRetry}>
          Retry
        </Button>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground">
      <Folder size={64} weight="duotone" className="mb-4 opacity-50" />
      {viewScope === "shared" ? (
        <>
          <p className="text-lg font-medium">Nothing shared with you yet</p>
          <p className="text-sm">Files and folders shared with you will appear here</p>
        </>
      ) : (
        <>
          <p className="text-lg font-medium">No files yet</p>
          <p className="text-sm mb-4">Right-click to upload files or create a folder</p>
          <div className="flex items-center gap-2">
            {onUpload && (
              <Button size="md" onClick={onUpload}>
                <CloudArrowUp size={16} />
                Upload Files
              </Button>
            )}
            {onUploadFolder && (
              <Button size="md" variant="outline" onClick={onUploadFolder}>
                <FolderOpen size={16} weight="duotone" />
                Upload Folder
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
