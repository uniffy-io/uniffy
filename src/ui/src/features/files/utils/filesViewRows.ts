import type { SerializedFile } from "@/features/files/store/filesThunks";
import type { SerializedTreeNode } from "@/features/files/store/filesTreeThunks";

// Folders are virtual items like files. A scroller header is not windowed, and react-virtuoso
// renders one extra header height of rows past the viewport, so a tall folder header would mount
// hundreds of rows the reader cannot see.

/** One row of the list view; the folders of the current folder come before its files. */
export type ListItem =
  | { kind: "folder"; folder: SerializedTreeNode }
  | { kind: "file"; file: SerializedFile };

/** One row of cards in the grid view. */
export type GridRow =
  | { kind: "folders"; folders: SerializedTreeNode[] }
  | { kind: "files"; files: SerializedFile[] };

/**
 * Where the files start among a view's virtual items and how many files one item holds. Scroll
 * positions are stored as file indexes, so they outlive a change of columns or folders.
 */
export interface FilesItemLayout {
  firstFileItem: number;
  filesPerItem: number;
}

export function listItems(folders: SerializedTreeNode[], files: SerializedFile[]): ListItem[] {
  const items: ListItem[] = folders.map((folder) => ({ kind: "folder", folder }));
  for (const file of files) items.push({ kind: "file", file });
  return items;
}

/** Column count of `repeat(auto-fill, minmax(cardMinWidth, 1fr))` with `gap` between columns. */
export function gridColumns(width: number, cardMinWidth: number, gap: number): number {
  return Math.max(1, Math.floor((width + gap) / (cardMinWidth + gap)));
}

/** Folders fill their own rows, then files start on a fresh row, as in a single CSS grid. */
export function gridRows(
  folders: SerializedTreeNode[],
  files: SerializedFile[],
  columns: number,
): GridRow[] {
  const rows: GridRow[] = [];
  for (let start = 0; start < folders.length; start += columns) {
    rows.push({ kind: "folders", folders: folders.slice(start, start + columns) });
  }
  for (let start = 0; start < files.length; start += columns) {
    rows.push({ kind: "files", files: files.slice(start, start + columns) });
  }
  return rows;
}

/** The item holding file `fileIndex`; the first file opens at the top, folders included. */
export function itemOfFile(fileIndex: number, layout: FilesItemLayout): number {
  if (fileIndex <= 0) return 0;
  return layout.firstFileItem + Math.floor(fileIndex / layout.filesPerItem);
}

/** The first file of item `itemIndex`; a folder item counts as the first file. */
export function fileOfItem(itemIndex: number, layout: FilesItemLayout): number {
  return Math.max(0, (itemIndex - layout.firstFileItem) * layout.filesPerItem);
}
