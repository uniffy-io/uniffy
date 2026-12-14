import { useCallback, useMemo, type CSSProperties } from "react";
import { Virtuoso, type Components, type ListRange } from "react-virtuoso";
import { FileCard } from "@/features/files/components/list/FileCard";
import { FolderCard } from "@/features/files/components/list/FolderCard";
import {
  FilesPagingStatus,
  type FilesPaging,
  type IconSizeConfig,
} from "@/features/files/components/list/FilesViewItems";
import type { SerializedFile } from "@/features/files/store/filesThunks";
import type { SerializedTreeNode } from "@/features/files/store/filesTreeThunks";
import {
  gridColumns,
  gridRows,
  listItems,
  type GridRow,
  type ListItem,
} from "@/features/files/utils/filesViewRows";
import { useElementWidth } from "@/shared/hooks/useElementWidth";
import { cn } from "@/shared/utils/cn";

const INSET = "px-3 md:px-4";
const PIXELS_AHEAD = 300;

export interface TrashItemActions {
  onOpenFolder: (folderId: string) => void;
  onDeleteFolder: (folderId: string) => void;
  onDeleteFile: (fileId: string) => void;
  onRestoreFolder: (folderId: string) => void;
  onRestoreFile: (fileId: string) => void;
  onToggleFolderCheck: (folderId: string) => void;
  onToggleFileCheck: (fileId: string) => void;
}

interface TrashContext {
  sizeConfig: IconSizeConfig;
  isSelectMode: boolean;
  selectedFiles: ReadonlySet<string>;
  selectedFolders: ReadonlySet<string>;
  /** Only what was deleted on its own restores by itself; the rest comes back with its folder. */
  canRestore: boolean;
  actions: TrashItemActions;
  paging: FilesPaging;
  columns: number;
}

const noop = () => {};

function TrashFolder({
  folder,
  context,
  viewMode,
}: {
  folder: SerializedTreeNode;
  context: TrashContext;
  viewMode: "grid" | "list";
}) {
  const { actions, canRestore } = context;
  return (
    <FolderCard
      folder={folder}
      onOpen={actions.onOpenFolder}
      onDelete={actions.onDeleteFolder}
      onDownload={noop}
      onShare={noop}
      onRename={noop}
      onMove={noop}
      viewMode={viewMode}
      sizeConfig={viewMode === "grid" ? context.sizeConfig : undefined}
      isSelectMode={context.isSelectMode}
      isChecked={context.selectedFolders.has(folder.id)}
      onToggleCheck={actions.onToggleFolderCheck}
      canShare={false}
      trashMode
      canRestore={canRestore}
      onRestore={canRestore ? actions.onRestoreFolder : undefined}
    />
  );
}

function TrashFile({
  file,
  context,
  viewMode,
}: {
  file: SerializedFile;
  context: TrashContext;
  viewMode: "grid" | "list";
}) {
  const { actions, canRestore } = context;
  return (
    <FileCard
      file={file}
      isSelected={false}
      onSelect={noop}
      onOpen={noop}
      onDelete={actions.onDeleteFile}
      onDownload={noop}
      onShare={noop}
      onRename={noop}
      onUpdateTags={noop}
      onMove={noop}
      viewMode={viewMode}
      sizeConfig={viewMode === "grid" ? context.sizeConfig : undefined}
      isSelectMode={context.isSelectMode}
      isChecked={context.selectedFiles.has(file.id)}
      onToggleCheck={actions.onToggleFileCheck}
      canShare={false}
      trashMode
      canRestore={canRestore}
      onRestore={canRestore ? actions.onRestoreFile : undefined}
    />
  );
}

function Header() {
  return <div className="pt-3 md:pt-4" />;
}

function Footer({ context }: { context: TrashContext }) {
  return <FilesPagingStatus paging={context.paging} />;
}

const LIST_COMPONENTS: Components<ListItem, TrashContext> = { Header, Footer };
const GRID_COMPONENTS: Components<GridRow, TrashContext> = { Header, Footer };

function renderListItem(_index: number, item: ListItem, context: TrashContext) {
  return (
    <div className={cn(INSET, "pb-1")}>
      {item.kind === "folder" ? (
        <TrashFolder folder={item.folder} context={context} viewMode="list" />
      ) : (
        <TrashFile file={item.file} context={context} viewMode="list" />
      )}
    </div>
  );
}

function listItemKey(_index: number, item: ListItem) {
  return item.kind === "folder" ? `folder:${item.folder.id}` : item.file.id;
}

function renderGridRow(_index: number, row: GridRow, context: TrashContext) {
  return (
    <div
      className={cn("grid gap-[var(--files-card-gap)] pb-[var(--files-card-gap)]", INSET)}
      style={{ gridTemplateColumns: `repeat(${context.columns}, minmax(0, 1fr))` }}
    >
      {row.kind === "folders"
        ? row.folders.map((folder) => (
            <TrashFolder key={folder.id} folder={folder} context={context} viewMode="grid" />
          ))
        : row.files.map((file) => (
            <TrashFile key={file.id} file={file} context={context} viewMode="grid" />
          ))}
    </div>
  );
}

function gridRowKey(_index: number, row: GridRow) {
  return row.kind === "folders" ? `folders:${row.folders[0].id}` : `files:${row.files[0].id}`;
}

interface TrashItemsViewProps {
  viewMode: "grid" | "list";
  folders: SerializedTreeNode[];
  files: SerializedFile[];
  sizeConfig: IconSizeConfig;
  isSelectMode: boolean;
  selectedFiles: ReadonlySet<string>;
  selectedFolders: ReadonlySet<string>;
  canRestore: boolean;
  actions: TrashItemActions;
  paging: FilesPaging;
  onEndReached: () => void;
}

/** One trash level, folders before files; only the rows near the viewport are mounted. */
export function TrashItemsView(props: TrashItemsViewProps) {
  const [probeRef, width] = useElementWidth<HTMLDivElement>();
  const { cardMinWidth, gap } = props.sizeConfig;
  const columns =
    props.viewMode === "grid" && width > 0 ? gridColumns(width, cardMinWidth, gap) : 1;
  const context = useMemo<TrashContext>(
    () => ({
      sizeConfig: props.sizeConfig,
      isSelectMode: props.isSelectMode,
      selectedFiles: props.selectedFiles,
      selectedFolders: props.selectedFolders,
      canRestore: props.canRestore,
      actions: props.actions,
      paging: props.paging,
      columns,
    }),
    [
      props.sizeConfig,
      props.isSelectMode,
      props.selectedFiles,
      props.selectedFolders,
      props.canRestore,
      props.actions,
      props.paging,
      columns,
    ],
  );
  const items = useMemo(() => listItems(props.folders, props.files), [props.folders, props.files]);
  const rows = useMemo(
    () => gridRows(props.folders, props.files, columns),
    [props.folders, props.files, columns],
  );
  const { onEndReached } = props;
  const lastRow = rows.length - 1;
  // endReached can miss a first scroll that lands on the last row; the rendered range still
  // reports it, and the next page ignores a repeated ask.
  const handleRangeChanged = useCallback(
    (range: ListRange) => {
      if (lastRow >= 0 && range.endIndex >= lastRow) onEndReached();
    },
    [lastRow, onEndReached],
  );
  const style = { "--files-card-gap": `${gap}px` } as CSSProperties;

  return (
    <div className="flex-1 min-h-0 flex flex-col" style={style}>
      {/* Measures the width the grid rows lay out in. */}
      <div className={INSET} aria-hidden>
        <div ref={probeRef} />
      </div>
      {props.viewMode === "list" ? (
        <Virtuoso
          className="flex-1"
          data={items}
          context={context}
          components={LIST_COMPONENTS}
          itemContent={renderListItem}
          computeItemKey={listItemKey}
          increaseViewportBy={{ top: 0, bottom: PIXELS_AHEAD }}
          endReached={onEndReached}
        />
      ) : (
        width > 0 && (
          <Virtuoso
            className="flex-1"
            data={rows}
            context={context}
            components={GRID_COMPONENTS}
            itemContent={renderGridRow}
            computeItemKey={gridRowKey}
            increaseViewportBy={{ top: 0, bottom: PIXELS_AHEAD }}
            endReached={onEndReached}
            rangeChanged={handleRangeChanged}
          />
        )
      )}
    </div>
  );
}
