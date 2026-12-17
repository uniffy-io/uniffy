import { useCallback, useEffect, useRef, useState } from "react";
import { CaretDown, CaretRight, CircleNotch, Folder, FolderOpen } from "@phosphor-icons/react";
import { useAppDispatch } from "@/app/hooks";
import { fetchFolderOptions, type FolderOption } from "@/features/notes/store/notesThunks";
import type { TreeSection } from "@/features/notes/utils/notesTreeUtils";
import { cn } from "@/shared/utils/cn";

const ROOT = "";

interface FolderLevel {
  ids: string[];
  nextCursor: string | null;
  loading: boolean;
  failed: boolean;
}

const EMPTY_LEVEL: FolderLevel = { ids: [], nextCursor: null, loading: false, failed: false };

interface NoteFolderPickerProps {
  section: TreeSection;
  /** The note being moved: it and everything below it cannot be its own destination. */
  excludeId: string;
  selectedId: string | null;
  onSelect: (folderId: string | null) => void;
}

/** Folders of one section, loaded a level at a time as the user opens them. */
export function NoteFolderPicker({
  section,
  excludeId,
  selectedId,
  onSelect,
}: NoteFolderPickerProps) {
  const dispatch = useAppDispatch();
  const [levels, setLevels] = useState<Record<string, FolderLevel>>({});
  const [folders, setFolders] = useState<Record<string, FolderOption>>({});
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());

  const fetchLevel = useCallback(
    async (parentId: string | null, cursor?: string) => {
      const key = parentId ?? ROOT;
      try {
        const page = await dispatch(fetchFolderOptions({ section, parentId, cursor })).unwrap();
        setFolders((previous) => {
          const next = { ...previous };
          for (const folder of page.folders) next[folder.id] = folder;
          return next;
        });
        setLevels((previous) => {
          const earlier = cursor ? (previous[key]?.ids ?? []) : [];
          const added = page.folders
            .map((folder) => folder.id)
            .filter((id) => !earlier.includes(id));
          return {
            ...previous,
            [key]: {
              ids: [...earlier, ...added],
              nextCursor: page.nextCursor,
              loading: false,
              failed: false,
            },
          };
        });
      } catch {
        setLevels((previous) => ({
          ...previous,
          [key]: { ...(previous[key] ?? EMPTY_LEVEL), loading: false, failed: true },
        }));
      }
    },
    [dispatch, section],
  );

  const rootRequested = useRef(false);
  useEffect(() => {
    if (rootRequested.current) return;
    rootRequested.current = true;
    void fetchLevel(null);
  }, [fetchLevel]);

  const loadLevel = useCallback(
    (parentId: string | null, more: boolean) => {
      const key = parentId ?? ROOT;
      const level = levels[key];
      if (level?.loading) return;
      setLevels((previous) => ({
        ...previous,
        [key]: { ...(previous[key] ?? EMPTY_LEVEL), loading: true, failed: false },
      }));
      void fetchLevel(parentId, more ? (level?.nextCursor ?? undefined) : undefined);
    },
    [levels, fetchLevel],
  );

  const toggleFolder = useCallback(
    (folderId: string) => {
      const opening = !expanded.has(folderId);
      setExpanded((previous) => {
        const next = new Set(previous);
        if (opening) next.add(folderId);
        else next.delete(folderId);
        return next;
      });
      if (opening && !levels[folderId]) loadLevel(folderId, false);
    },
    [expanded, levels, loadLevel],
  );

  const renderLevel = (parentId: string | null, depth: number): React.ReactNode => {
    const key = parentId ?? ROOT;
    const level = levels[key] ?? (parentId === null ? { ...EMPTY_LEVEL, loading: true } : null);
    if (!level) return null;
    const ids = level.ids.filter((id) => id !== excludeId);
    const indent = { paddingLeft: `${depth * 16 + 8}px` };
    return (
      <>
        {ids.map((id) => {
          const folder = folders[id];
          if (!folder) return null;
          const isExpanded = expanded.has(id);
          const isSelected = selectedId === id;
          return (
            <div key={id}>
              <div
                className={cn(
                  "flex items-center gap-2 px-2 py-1.5 rounded-md cursor-pointer transition-colors",
                  isSelected ? "bg-primary/10 ring-1 ring-primary" : "hover:bg-muted",
                )}
                style={indent}
                onClick={() => onSelect(id)}
              >
                {folder.hasChildren ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleFolder(id);
                    }}
                    className="p-0.5"
                    aria-label={isExpanded ? "Collapse folder" : "Expand folder"}
                  >
                    {isExpanded ? (
                      <CaretDown size={12} weight="bold" className="text-muted-foreground" />
                    ) : (
                      <CaretRight size={12} weight="bold" className="text-muted-foreground" />
                    )}
                  </button>
                ) : (
                  <span className="w-4" />
                )}
                {isExpanded ? (
                  <FolderOpen size={16} weight="duotone" className="text-muted-foreground" />
                ) : (
                  <Folder size={16} weight="duotone" className="text-muted-foreground" />
                )}
                <span className="text-sm truncate flex-1">{folder.title}</span>
              </div>
              {isExpanded && renderLevel(id, depth + 1)}
            </div>
          );
        })}
        {level.loading && (
          <div
            className="flex items-center gap-2 px-2 py-1.5 text-xs text-muted-foreground"
            style={indent}
          >
            <CircleNotch size={12} className="animate-spin" />
            Loading
          </div>
        )}
        {level.failed && (
          <button
            type="button"
            onClick={() => loadLevel(parentId, false)}
            className="w-full px-2 py-1.5 text-left text-xs text-muted-foreground hover:text-foreground focus-ring rounded-md"
            style={indent}
          >
            Could not load. Retry
          </button>
        )}
        {level.nextCursor && !level.loading && (
          <button
            type="button"
            onClick={() => loadLevel(parentId, true)}
            className="w-full px-2 py-1.5 text-left text-xs text-muted-foreground hover:text-foreground focus-ring rounded-md"
            style={indent}
          >
            Show more
          </button>
        )}
        {parentId === null &&
          !level.loading &&
          !level.failed &&
          ids.length === 0 &&
          !level.nextCursor && (
            <div className="px-3 py-4 text-center text-sm text-muted-foreground">
              No folders in {section === "organization" ? "Organization" : "Personal Space"}
            </div>
          )}
      </>
    );
  };

  return <div className="py-1">{renderLevel(null, 0)}</div>;
}
