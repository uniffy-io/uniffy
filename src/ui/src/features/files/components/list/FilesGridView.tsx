import { useCallback, useMemo, type CSSProperties } from "react";
import { Virtuoso, type Components, type ListRange } from "react-virtuoso";
import {
  FileItem,
  FilesPagingStatus,
  FolderItem,
  type FilesItemsContext,
  type FilesViewContext,
} from "@/features/files/components/list/FilesViewItems";
import { useFileListPaging } from "@/features/files/hooks/useFileListPaging";
import { useFileListScroll } from "@/features/files/hooks/useFileListScroll";
import type { FileList } from "@/features/files/store/fileLists";
import type { SerializedFile } from "@/features/files/store/filesThunks";
import { gridColumns, gridRows, type GridRow } from "@/features/files/utils/filesViewRows";
import { useElementWidth } from "@/shared/hooks/useElementWidth";
import { cn } from "@/shared/utils/cn";

// A virtual list of card rows rather than VirtuosoGrid: folder and file cards differ in height,
// and the grid sizes every cell by the first one.
const GRID_INSET = "px-3 md:px-4";
const ROW_CLASS = cn("grid gap-[var(--files-card-gap)] pb-[var(--files-card-gap)]", GRID_INSET);
const PIXELS_AHEAD = 300;

interface GridContext extends FilesViewContext {
  columns: number;
}

function GridHeader() {
  return <div className="pt-3 md:pt-4" />;
}

function GridFooter({ context }: { context: GridContext }) {
  return <FilesPagingStatus paging={context.paging} />;
}

const GRID_COMPONENTS: Components<GridRow, GridContext> = {
  Header: GridHeader,
  Footer: GridFooter,
};

function renderRow(_index: number, row: GridRow, context: GridContext) {
  return (
    <div
      className={ROW_CLASS}
      style={{ gridTemplateColumns: `repeat(${context.columns}, minmax(0, 1fr))` }}
    >
      {row.kind === "folders"
        ? row.folders.map((folder) => (
            <FolderItem key={folder.id} folder={folder} context={context} viewMode="grid" />
          ))
        : row.files.map((file) => (
            <FileItem key={file.id} file={file} context={context} viewMode="grid" />
          ))}
    </div>
  );
}

function rowKey(_index: number, row: GridRow) {
  return row.kind === "folders" ? `folders:${row.folders[0].id}` : `files:${row.files[0].id}`;
}

interface FilesGridViewProps {
  listKey: string;
  list: FileList | undefined;
  /** Loaded rows of the list, in server order. */
  files: SerializedFile[];
  context: FilesItemsContext;
}

function GridRows({
  listKey,
  list,
  files,
  context: items,
  columns,
}: FilesGridViewProps & { columns: number }) {
  const { folders } = items;
  const rows = useMemo(() => gridRows(folders, files, columns), [folders, files, columns]);
  const { initialItemIndex, onRangeChanged } = useFileListScroll(listKey, list, {
    firstFileItem: Math.ceil(folders.length / columns),
    filesPerItem: columns,
  });
  const { context: viewContext, onEndReached } = useFileListPaging(listKey, list, items);
  const context = useMemo<GridContext>(() => ({ ...viewContext, columns }), [viewContext, columns]);
  const lastRow = rows.length - 1;
  // endReached can miss a first scroll that lands on the last row (End key, scrollbar drag); the
  // rendered range still reports it, and paging ignores a repeated ask.
  const handleRangeChanged = useCallback(
    (range: ListRange) => {
      onRangeChanged(range);
      if (lastRow >= 0 && range.endIndex >= lastRow) onEndReached();
    },
    [onRangeChanged, onEndReached, lastRow],
  );
  return (
    <Virtuoso
      className="flex-1"
      data={rows}
      context={context}
      components={GRID_COMPONENTS}
      itemContent={renderRow}
      computeItemKey={rowKey}
      increaseViewportBy={{ top: 0, bottom: PIXELS_AHEAD }}
      initialTopMostItemIndex={initialItemIndex}
      endReached={onEndReached}
      rangeChanged={handleRangeChanged}
    />
  );
}

function GridScroller(props: FilesGridViewProps) {
  const [probeRef, width] = useElementWidth<HTMLDivElement>();
  const { cardMinWidth, gap } = props.context.sizeConfig;
  const columns = width > 0 ? gridColumns(width, cardMinWidth, gap) : 0;
  const style = { "--files-card-gap": `${gap}px` } as CSSProperties;
  return (
    <div className="flex-1 min-h-0 flex flex-col" style={style}>
      {/* Measures the width the rows lay out in; the rows open once the column count is known. */}
      <div className={GRID_INSET} aria-hidden>
        <div ref={probeRef} />
      </div>
      {columns > 0 && <GridRows {...props} columns={columns} />}
    </div>
  );
}

/** Grid view: rows of folder cards, then rows of file cards; only rows near the viewport mount. */
export function FilesGridView(props: FilesGridViewProps) {
  return <GridScroller key={props.listKey} {...props} />;
}
