import { useCallback, useMemo } from "react";
import {
  ArrowRight,
  BookmarkSimple,
  CheckSquare,
  FileArrowDown,
  Funnel,
  List,
  ShareNetwork,
  SidebarSimple,
  Square,
  SquaresFour,
  Trash,
  X,
} from "@phosphor-icons/react";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
import { cn } from "@/shared/utils/cn";
import { Select, type SelectOption } from "@/components/ui/select";
import { renderIcon } from "@/components/icon-picker";
import { useBreakpoint } from "@/shared/hooks/useBreakpoint";
import { useSavedFilters } from "@/features/files/hooks/useSavedFilters";
import { useApplyFilter } from "@/features/files/hooks/useApplyFilter";
import {
  clearActiveFilter,
  setIconSize,
  setSelectMode,
  setSortBy,
  setSortOrder,
  setViewMode,
  toggleDetailsPanel,
} from "@/features/files/store/filesSlice";
import { IconSizeSlider } from "@/features/files/components/list/IconSizeSlider";
import {
  SORT_OPTIONS,
  SORT_ORDER_OPTIONS,
  type SortByValue,
  type SortOrderValue,
} from "@/features/files/components/list/constants";

const BULK_BUTTON =
  "flex items-center gap-1.5 px-2 md:px-3 py-1.5 text-sm rounded-md transition-colors disabled:opacity-50";

function plural(count: number, noun: string, atLeast = false): string {
  return `${count.toLocaleString()}${atLeast ? "+" : ""} ${noun}${count !== 1 || atLeast ? "s" : ""}`;
}

interface FilesToolbarProps {
  folderCount: number;
  /** Files the server counts for the list, loaded or not. */
  fileCount: number;
  /** The server stopped counting at its cap, so more than `fileCount` files match. */
  fileCountCapped?: boolean;
  /** Loaded files plus folders; select all reaches exactly these. */
  loadedItemCount: number;
  selectedCount: number;
  selectedFileCount: number;
  allSelected: boolean;
  someSelected: boolean;
  onSelectAll: () => void;
  onClearSelection: () => void;
  onExitSelectMode: () => void;
  bulkLoading: boolean;
  bulkDeleteAllowed: boolean;
  onBulkBookmark: () => void;
  onBulkMove: () => void;
  /** Absent when this surface cannot download. */
  onBulkDownload?: () => void;
  onBulkDelete: () => void;
  onShareFile: (fileId: string, filename: string) => void;
  onToggleSidebar?: () => void;
}

/** Counts and selection on the left; bulk actions in select mode, view controls otherwise. */
export function FilesToolbar({
  folderCount,
  fileCount,
  fileCountCapped = false,
  loadedItemCount,
  selectedCount,
  selectedFileCount,
  allSelected,
  someSelected,
  onSelectAll,
  onClearSelection,
  onExitSelectMode,
  bulkLoading,
  bulkDeleteAllowed,
  onBulkBookmark,
  onBulkMove,
  onBulkDownload,
  onBulkDelete,
  onShareFile,
  onToggleSidebar,
}: FilesToolbarProps) {
  const dispatch = useAppDispatch();
  const { isMobile } = useBreakpoint();
  const isSelectMode = useAppSelector((state) => state.files.isSelectMode);
  const viewMode = useAppSelector((state) => state.files.viewMode);
  const iconSize = useAppSelector((state) => state.files.iconSize);
  const sortBy = useAppSelector((state) => state.files.filters.sortBy);
  const sortOrder = useAppSelector((state) => state.files.filters.sortOrder);
  const activeFilterId = useAppSelector((state) => state.files.activeFilter.id);
  const hasActiveFilter = useAppSelector((state) => state.files.activeFilter.criteria !== null);
  const isDetailsPanelOpen = useAppSelector((state) => state.files.isDetailsPanelOpen);
  const currentFile = useAppSelector((state) =>
    state.files.currentFileId ? (state.files.filesById[state.files.currentFileId] ?? null) : null,
  );

  const { filters: savedFilters } = useSavedFilters();
  const { applyFilter } = useApplyFilter();

  const filterOptions = useMemo((): SelectOption<string>[] => {
    const options: SelectOption<string>[] = [
      { value: "", label: "All Files", icon: <Funnel size={14} weight="regular" /> },
    ];
    savedFilters.forEach((filter) => {
      let icon: React.ReactNode;
      if (filter.icon) {
        icon =
          filter.icon.type === "emoji" ? (
            <span className="text-sm leading-none">{filter.icon.value}</span>
          ) : (
            renderIcon(filter.icon, undefined, 14)
          );
      } else {
        icon = (
          <Funnel
            size={14}
            weight={filter.isPreset ? "fill" : "duotone"}
            className="text-primary"
          />
        );
      }
      options.push({ value: filter.id, label: filter.name, icon });
    });
    return options;
  }, [savedFilters]);

  const handleFilterChange = useCallback(
    (filterId: string) => {
      if (!filterId) {
        // The current folder stays.
        dispatch(clearActiveFilter());
        return;
      }
      const filter = savedFilters.find((f) => f.id === filterId);
      if (filter) applyFilter(filter);
    },
    [dispatch, savedFilters, applyFilter],
  );

  return (
    <div
      className={cn(
        "flex items-center justify-between px-3 md:px-4 py-2 border-b border-border gap-2",
        isSelectMode && "bg-primary/5",
      )}
    >
      <div className="flex items-center gap-2 md:gap-3 min-w-0">
        {isMobile && onToggleSidebar && (
          <button
            onClick={onToggleSidebar}
            className="p-1.5 rounded-md bg-transparent hover:bg-muted transition-colors shrink-0"
            title="Show sidebar"
          >
            <SidebarSimple size={16} className="text-primary" />
          </button>
        )}

        {!isSelectMode && loadedItemCount > 0 && (
          <button
            onClick={() => dispatch(setSelectMode(true))}
            className="flex items-center gap-1.5 px-2 md:px-3 py-1.5 rounded-md border border-border text-muted-foreground hover:text-foreground hover:bg-muted transition-colors shrink-0"
            title="Select files"
          >
            <CheckSquare size={16} />
            <span className="hidden sm:inline text-sm">Select</span>
          </button>
        )}

        {isSelectMode ? (
          <>
            <button
              onClick={allSelected ? onClearSelection : onSelectAll}
              className="p-1 rounded hover:bg-muted transition-colors shrink-0"
              title={allSelected ? "Clear selection" : "Select all loaded items"}
            >
              {allSelected ? (
                <CheckSquare size={20} weight="fill" className="text-primary" />
              ) : someSelected ? (
                <CheckSquare size={20} weight="duotone" className="text-primary" />
              ) : (
                <Square size={20} weight="regular" className="text-muted-foreground" />
              )}
            </button>
            <span className="text-sm font-medium truncate">
              {selectedCount > 0 ? `${selectedCount} selected` : "Select items"}
            </span>
            <button
              onClick={onExitSelectMode}
              className="p-1 rounded-md hover:bg-muted transition-colors shrink-0"
              title="Exit select mode"
            >
              <X size={18} className="text-muted-foreground" />
            </button>
          </>
        ) : (
          <span className="text-sm text-muted-foreground truncate">
            {folderCount > 0 && plural(folderCount, "folder")}
            {folderCount > 0 && fileCount > 0 && ", "}
            {fileCount > 0 && plural(fileCount, "file", fileCountCapped)}
            {folderCount === 0 && fileCount === 0 && "Empty"}
          </span>
        )}
      </div>

      <div className="flex items-center gap-1 md:gap-3 shrink-0">
        {isSelectMode ? (
          <>
            <button
              onClick={onBulkBookmark}
              disabled={bulkLoading || selectedFileCount === 0}
              className={cn(BULK_BUTTON, "text-primary hover:bg-primary/10")}
              title="Bookmark selected"
            >
              <BookmarkSimple size={16} weight="duotone" />
              <span className="hidden md:inline">Bookmark</span>
            </button>

            <button
              onClick={onBulkMove}
              disabled={bulkLoading || selectedCount === 0}
              className={cn(BULK_BUTTON, "text-primary hover:bg-primary/10")}
              title="Move selected"
            >
              <ArrowRight size={16} />
              <span className="hidden md:inline">Move</span>
            </button>

            {onBulkDownload && (
              <button
                onClick={onBulkDownload}
                disabled={bulkLoading || selectedCount === 0}
                className={cn(BULK_BUTTON, "text-primary hover:bg-primary/10")}
                title="Download selected files as zip"
              >
                <FileArrowDown size={16} />
                <span className="hidden md:inline">Download</span>
              </button>
            )}

            <button
              onClick={onBulkDelete}
              disabled={bulkLoading || selectedCount === 0 || !bulkDeleteAllowed}
              className={cn(BULK_BUTTON, "text-destructive hover:bg-destructive/10")}
              title={
                bulkDeleteAllowed ? "Delete selected" : "Selection includes items you cannot delete"
              }
            >
              <Trash size={16} />
              <span className="hidden md:inline">Delete</span>
            </button>
          </>
        ) : (
          <>
            {/* A restored filter still hides files after its saved filter is gone, so the
                clear control shows on its own too. */}
            {(savedFilters.length > 0 || hasActiveFilter) && (
              <div className="hidden sm:flex items-center gap-1">
                {savedFilters.length > 0 && (
                  <Select
                    value={activeFilterId ?? ""}
                    onChange={handleFilterChange}
                    options={filterOptions}
                    size="sm"
                    placeholder="Filter"
                  />
                )}
                {hasActiveFilter && (
                  <button
                    onClick={() => dispatch(clearActiveFilter())}
                    className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                    title="Clear filter"
                  >
                    <X size={14} weight="bold" />
                  </button>
                )}
                <div className="h-6 w-px bg-border" />
              </div>
            )}

            <div className="hidden sm:flex items-center gap-1">
              <Select
                value={sortBy}
                onChange={(value) => dispatch(setSortBy(value as SortByValue))}
                options={[...SORT_OPTIONS]}
                size="sm"
              />
              <Select
                value={sortOrder}
                onChange={(value: SortOrderValue) => dispatch(setSortOrder(value))}
                options={[...SORT_ORDER_OPTIONS]}
                size="sm"
              />
              <div className="h-6 w-px bg-border" />
            </div>

            <div className="flex items-center gap-0.5">
              <button
                onClick={() => dispatch(setViewMode("grid"))}
                className={cn(
                  "px-2 py-1 rounded-md transition-colors",
                  viewMode === "grid"
                    ? "text-primary bg-primary/10"
                    : "text-muted-foreground hover:text-foreground hover:bg-muted",
                )}
                title="Grid view"
              >
                <SquaresFour size={16} />
              </button>
              <button
                onClick={() => dispatch(setViewMode("list"))}
                className={cn(
                  "px-2 py-1 rounded-md transition-colors",
                  viewMode === "list"
                    ? "text-primary bg-primary/10"
                    : "text-muted-foreground hover:text-foreground hover:bg-muted",
                )}
                title="List view"
              >
                <List size={16} />
              </button>
            </div>

            {viewMode === "grid" && (
              <div className="hidden md:flex items-center gap-1">
                <div className="h-6 w-px bg-border" />
                <IconSizeSlider value={iconSize} onChange={(size) => dispatch(setIconSize(size))} />
              </div>
            )}

            {currentFile && (
              <>
                <div className="h-6 w-px bg-border" />
                <button
                  onClick={() => onShareFile(currentFile.id, currentFile.filename)}
                  className="p-2 rounded-md bg-transparent hover:bg-muted transition-colors"
                  title="Share"
                >
                  <ShareNetwork size={20} weight="duotone" className="text-primary" />
                </button>
              </>
            )}

            <div className="h-6 w-px bg-border" />
            <button
              onClick={() => dispatch(toggleDetailsPanel())}
              className={cn(
                "px-2 py-1 rounded-md transition-colors",
                isDetailsPanelOpen
                  ? "text-primary bg-primary/10"
                  : "text-muted-foreground hover:text-foreground hover:bg-muted",
              )}
              title={isDetailsPanelOpen ? "Hide details" : "Show details"}
            >
              <SidebarSimple size={16} className="transform -scale-x-100" />
            </button>
          </>
        )}
      </div>
    </div>
  );
}
