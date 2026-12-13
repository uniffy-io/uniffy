import { useMemo } from "react";
import { Virtuoso, type Components } from "react-virtuoso";
import { LIST_ROW_HEIGHT } from "@/features/files/components/list/constants";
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
import { listItems, type ListItem } from "@/features/files/utils/filesViewRows";

// Rows below the viewport render ahead so the next page is asked for before the end shows.
const ROWS_AHEAD = 5;

function ListHeader({ context }: { context: FilesViewContext }) {
  const showOwner = context.viewScope === "shared" || context.viewScope === "organization";
  return (
    <div className="flex items-center gap-4 px-3 md:px-4 py-2 text-xs font-medium text-muted-foreground uppercase tracking-wider border-b border-border bg-muted/30">
      {context.isSelectMode && <div className="flex-shrink-0 w-5" />}
      <div className="w-8" />
      <div className="flex-1">Name</div>
      <div className="hidden lg:block w-36">Tags</div>
      {showOwner && <div className="hidden md:block w-28">Owner</div>}
      <div className="w-24 text-right">Size</div>
      <div className="hidden lg:block w-20 text-right">Items</div>
      <div className="hidden sm:block w-24 text-right">Modified</div>
    </div>
  );
}

function ListFooter({ context }: { context: FilesViewContext }) {
  return <FilesPagingStatus paging={context.paging} />;
}

const LIST_COMPONENTS: Components<ListItem, FilesViewContext> = {
  Header: ListHeader,
  Footer: ListFooter,
};

function renderRow(_index: number, item: ListItem, context: FilesViewContext) {
  if (item.kind === "folder") {
    return <FolderItem folder={item.folder} context={context} viewMode="list" />;
  }
  return <FileItem file={item.file} context={context} viewMode="list" />;
}

function rowKey(_index: number, item: ListItem) {
  return item.kind === "folder" ? `folder:${item.folder.id}` : item.file.id;
}

interface FilesListViewProps {
  listKey: string;
  list: FileList | undefined;
  /** Loaded rows of the list, in server order. */
  files: SerializedFile[];
  context: FilesItemsContext;
}

function ListScroller({ listKey, list, files, context: items }: FilesListViewProps) {
  const { folders } = items;
  const data = useMemo(() => listItems(folders, files), [folders, files]);
  const { initialItemIndex, onRangeChanged } = useFileListScroll(listKey, list, {
    firstFileItem: folders.length,
    filesPerItem: 1,
  });
  const { context, onEndReached } = useFileListPaging(listKey, list, items);
  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <Virtuoso
        className="flex-1"
        data={data}
        context={context}
        components={LIST_COMPONENTS}
        itemContent={renderRow}
        computeItemKey={rowKey}
        fixedItemHeight={LIST_ROW_HEIGHT}
        increaseViewportBy={{ top: 0, bottom: LIST_ROW_HEIGHT * ROWS_AHEAD }}
        initialTopMostItemIndex={initialItemIndex}
        endReached={onEndReached}
        rangeChanged={onRangeChanged}
      />
    </div>
  );
}

/** List view: folder rows, then file rows; only the rows near the viewport are mounted. */
export function FilesListView(props: FilesListViewProps) {
  return <ListScroller key={props.listKey} {...props} />;
}
