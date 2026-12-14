import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UnknownAction } from "@reduxjs/toolkit";
import { useFileListScroll } from "@/features/files/hooks/useFileListScroll";
import {
  fetchFilesPage,
  filesReducer,
  setFileListScrollIndex,
  type FilesState,
} from "@/features/files/store/filesSlice";
import { fileListKey, type FileListParams } from "@/features/files/store/fileLists";
import type { SerializedFile } from "@/features/files/store/filesThunks";
import type { FilesItemLayout } from "@/features/files/utils/filesViewRows";

// Effects are collected instead of run, so a test can mount and unmount the hook by hand.
const fixture = vi.hoisted(() => ({
  effects: [] as Array<() => void | (() => void)>,
  dispatched: [] as UnknownAction[],
}));

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useEffect: (effect: () => void | (() => void)) => fixture.effects.push(effect),
  useRef: (current: unknown) => ({ current }),
  useCallback: (callback: unknown) => callback,
  useState: (initial: unknown) => [typeof initial === "function" ? initial() : initial, vi.fn()],
}));
vi.mock("@/app/hooks", () => ({
  useAppDispatch: () => (action: UnknownAction) => fixture.dispatched.push(action),
}));

const ROOT: FileListParams = {
  folderId: null,
  viewScope: "all",
  sortBy: "updated_at",
  sortOrder: "desc",
  filter: null,
};
const ROOT_KEY = fileListKey(ROOT);

function loaded(count: number): FilesState {
  const files = Array.from({ length: count }, (_, i) => ({ id: `f${i}` }) as SerializedFile);
  const pending = filesReducer(undefined, fetchFilesPage.pending("seed", { params: ROOT }));
  return filesReducer(
    pending,
    fetchFilesPage.fulfilled(
      {
        files,
        nextCursor: null,
        totalCount: count,
        totalCountCapped: false,
        fetchedAt: Date.now(),
      },
      "seed",
      { params: ROOT },
    ),
  );
}

/** A component called as a plain function; the React hooks it reaches are the stubs above. */
function ScrollProbe({
  state,
  layout = { firstFileItem: 0, filesPerItem: 1 },
}: {
  state: FilesState;
  layout?: FilesItemLayout;
}) {
  fixture.effects = [];
  const scroll = useFileListScroll(ROOT_KEY, state.lists[ROOT_KEY], layout);
  const cleanups = fixture.effects.flatMap((effect) => {
    const cleanup = effect();
    return cleanup ? [cleanup] : [];
  });
  return { ...scroll, unmount: () => cleanups.forEach((cleanup) => cleanup()) };
}

beforeEach(() => {
  fixture.dispatched = [];
});

describe("useFileListScroll", () => {
  it("stores the top row once on unmount and restores it on the next mount", () => {
    let state = loaded(300);
    const first = ScrollProbe({ state });
    expect(first.initialItemIndex).toBe(0);

    first.onRangeChanged({ startIndex: 40, endIndex: 52 });
    first.onRangeChanged({ startIndex: 180, endIndex: 192 });
    expect(fixture.dispatched).toEqual([]);

    first.unmount();
    expect(fixture.dispatched).toEqual([setFileListScrollIndex({ key: ROOT_KEY, index: 180 })]);

    state = filesReducer(state, fixture.dispatched[0]);
    expect(ScrollProbe({ state }).initialItemIndex).toBe(180);
  });

  it("stores the restored row when the list was left without scrolling", () => {
    const state = filesReducer(loaded(300), setFileListScrollIndex({ key: ROOT_KEY, index: 90 }));
    const view = ScrollProbe({ state });

    view.unmount();

    expect(fixture.dispatched).toEqual([setFileListScrollIndex({ key: ROOT_KEY, index: 90 })]);
  });

  it("stores a file position that survives a change of columns and folders", () => {
    let state = loaded(300);
    // Two rows of folders, then six files per row.
    const grid = ScrollProbe({ state, layout: { firstFileItem: 2, filesPerItem: 6 } });

    grid.onRangeChanged({ startIndex: 10, endIndex: 13 });
    grid.unmount();
    expect(fixture.dispatched).toEqual([setFileListScrollIndex({ key: ROOT_KEY, index: 48 })]);

    state = filesReducer(state, fixture.dispatched[0]);
    // Three rows of folders and four files per row now: file 48 sits in row 3 + 12.
    const narrower = ScrollProbe({ state, layout: { firstFileItem: 3, filesPerItem: 4 } });
    expect(narrower.initialItemIndex).toBe(15);
  });

  it("stores the top of the files while the reader is among the folders", () => {
    const state = filesReducer(loaded(300), setFileListScrollIndex({ key: ROOT_KEY, index: 90 }));
    const list = ScrollProbe({ state, layout: { firstFileItem: 40, filesPerItem: 1 } });
    expect(list.initialItemIndex).toBe(130);

    list.onRangeChanged({ startIndex: 12, endIndex: 24 });
    list.unmount();

    expect(fixture.dispatched).toEqual([setFileListScrollIndex({ key: ROOT_KEY, index: 0 })]);
  });
});
