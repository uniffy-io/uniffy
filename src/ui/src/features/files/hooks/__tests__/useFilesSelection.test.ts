import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UnknownAction } from "@reduxjs/toolkit";
import { useFilesSelection } from "@/features/files/hooks/useFilesSelection";
import { filesReducer, type FilesState } from "@/features/files/store/filesSlice";

// The store is a plain reducer the stubbed hooks read and write.
const fixture = vi.hoisted(() => ({
  state: null as unknown as { files: FilesState },
}));

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useMemo: (factory: () => unknown) => factory(),
  useCallback: (callback: unknown) => callback,
}));
vi.mock("@/app/hooks", () => ({
  useAppDispatch: () => (action: UnknownAction) => {
    fixture.state = { files: filesReducer(fixture.state.files, action) };
  },
  useAppSelector: (selector: (state: { files: FilesState }) => unknown) => selector(fixture.state),
}));

const rows = (prefix: string, count: number, from = 0) =>
  Array.from({ length: count }, (_, index) => ({ id: `${prefix}${from + index}` }));

const LOADED_FILES = rows("f", 10);
const FOLDERS = rows("d", 2);

/** A component called as a plain function; every render reads the store as it stands. */
function SelectionProbe(files: { id: string }[], folders: { id: string }[]) {
  return useFilesSelection(files, folders);
}

beforeEach(() => {
  fixture.state = { files: filesReducer(undefined, { type: "@@init" }) };
});

describe("useFilesSelection", () => {
  it("selects the loaded rows between the anchor and a shift click", () => {
    SelectionProbe(LOADED_FILES, FOLDERS).toggleFile("f2", false);
    SelectionProbe(LOADED_FILES, FOLDERS).toggleFile("f6", true);

    expect(fixture.state.files.selectedFileIds).toEqual(["f2", "f3", "f4", "f5", "f6"]);
    expect(fixture.state.files.lastSelectedId).toBe("f6");
  });

  it("toggles only the clicked row when the anchor is no longer loaded", () => {
    SelectionProbe(rows("old", 3), FOLDERS).toggleFile("old1", false);
    SelectionProbe(LOADED_FILES, FOLDERS).toggleFile("f5", true);

    expect(fixture.state.files.selectedFileIds).toEqual(["old1", "f5"]);
  });

  it("does not stretch a shift click across files and folders", () => {
    SelectionProbe(LOADED_FILES, FOLDERS).toggleFile("f1", false);
    SelectionProbe(LOADED_FILES, FOLDERS).toggleFolder("d1", true);

    expect(fixture.state.files.selectedFileIds).toEqual(["f1"]);
    expect(fixture.state.files.selectedFolderIds).toEqual(["d1"]);
  });

  it("selects every loaded row and leaves a page that loads later unselected", () => {
    SelectionProbe(LOADED_FILES, FOLDERS).selectAll();

    const loaded = SelectionProbe(LOADED_FILES, FOLDERS);
    expect(loaded.selectedFileIds).toEqual(LOADED_FILES.map((file) => file.id));
    expect(loaded.selectedFolderIds).toEqual(["d0", "d1"]);
    expect(loaded.allSelected).toBe(true);
    expect(loaded.someSelected).toBe(false);

    const nextPage = SelectionProbe([...LOADED_FILES, ...rows("f", 5, 10)], FOLDERS);
    expect(nextPage.selectedCount).toBe(12);
    expect(nextPage.allSelected).toBe(false);
    expect(nextPage.someSelected).toBe(true);
  });

  it("reports nothing selected for an empty list", () => {
    const empty = SelectionProbe([], []);

    expect(empty.allSelected).toBe(false);
    expect(empty.someSelected).toBe(false);
  });
});
