import { useMemo } from "react";
import { CaretRight } from "@phosphor-icons/react";
import type { SerializedFolder } from "@/features/files/store/filesTreeThunks";

function buildFolderPath(
  folders: Record<string, SerializedFolder>,
  currentFolderId: string | null,
): Array<{ id: string; name: string }> {
  if (!currentFolderId || currentFolderId === "all") return [];

  const path: Array<{ id: string; name: string }> = [];
  let folderId: string | undefined = currentFolderId;
  while (folderId) {
    const folder: SerializedFolder | undefined = folders[folderId];
    if (!folder) break;
    path.unshift({ id: folder.id, name: folder.name });
    folderId = folder.parentId;
  }
  return path;
}

interface FolderBreadcrumbProps {
  folders: Record<string, SerializedFolder>;
  currentFolderId: string | null;
  /** null = the root. */
  onNavigate: (folderId: string | null) => void;
}

export function FolderBreadcrumb({ folders, currentFolderId, onNavigate }: FolderBreadcrumbProps) {
  const items = useMemo(
    () => buildFolderPath(folders, currentFolderId),
    [folders, currentFolderId],
  );
  if (items.length === 0) return null;

  return (
    <nav
      aria-label="Folder path"
      className="flex items-center gap-1 px-4 py-1.5 text-sm text-muted-foreground border-b border-border bg-muted/30 min-w-0"
    >
      <button
        type="button"
        onClick={() => onNavigate(null)}
        className="focus-ring rounded hover:text-foreground hover:underline shrink-0"
      >
        Files
      </button>
      {items.map((item, index) => {
        const isLast = index === items.length - 1;
        return (
          <span key={item.id} className="flex items-center gap-1 min-w-0">
            <CaretRight size={12} weight="bold" className="shrink-0 text-subtle-foreground" />
            {isLast ? (
              <span
                aria-current="page"
                className="truncate max-w-[200px] text-foreground font-medium"
                title={item.name}
              >
                {item.name}
              </span>
            ) : (
              <button
                type="button"
                onClick={() => onNavigate(item.id)}
                className="focus-ring rounded truncate max-w-[200px] hover:text-foreground hover:underline"
                title={item.name}
              >
                {item.name}
              </button>
            )}
          </span>
        );
      })}
    </nav>
  );
}
