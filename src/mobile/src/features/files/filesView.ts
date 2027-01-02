import { onAuthBoundary } from "@core/auth/sessionEvents";
import type { FilesScope, FilesSortKey, SortDir } from "@features/files/folderFiles";
import { createValueStore, useStoreValue } from "@shared/lib/valueStore";

type FilesView = { scope: FilesScope; gridMode: boolean; sortKey: FilesSortKey; sortDir: SortDir };

const DEFAULT_VIEW: FilesView = { scope: "all", gridMode: false, sortKey: "name", sortDir: "asc" };

const view = createValueStore(DEFAULT_VIEW);
onAuthBoundary(() => view.set(DEFAULT_VIEW));

function changeFilesView(change: Partial<FilesView>): void {
  view.set({ ...view.get(), ...change });
}

/** How files are listed. Every folder is a screen of its own, and all of them share the choice. */
export function useFilesView() {
  return { ...useStoreValue(view), changeFilesView };
}
