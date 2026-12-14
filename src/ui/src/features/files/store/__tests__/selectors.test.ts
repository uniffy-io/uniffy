import { describe, expect, it } from "vitest";
import type { RootState } from "@/app/store";
import {
  selectActiveFileListParams,
  selectRecentFilesLoading,
  selectRecentFilesStale,
} from "@/features/files/store/selectors";
import {
  fileListKey,
  RECENT_FILES_LIST,
  type FileList,
  type FilesViewScope,
} from "@/features/files/store/fileLists";
import type { SerializedFilterCriteria } from "@/features/files/store/savedFiltersSlice";

function stateWith(
  view: {
    folderId?: string | null;
    viewScope?: FilesViewScope;
    filter?: SerializedFilterCriteria | null;
  },
  lists: Record<string, FileList> = {},
): RootState {
  return {
    files: {
      filters: {
        folderId: view.folderId ?? null,
        viewScope: view.viewScope ?? "all",
        sortBy: "updated_at",
        sortOrder: "desc",
      },
      activeFilter: { id: null, name: null, criteria: view.filter ?? null },
      lists,
    },
  } as unknown as RootState;
}

function recentList(overrides: Partial<FileList>): Record<string, FileList> {
  return {
    [fileListKey(RECENT_FILES_LIST)]: {
      params: RECENT_FILES_LIST,
      ids: [],
      nextCursor: null,
      totalCount: 0,
      totalCountCapped: false,
      status: "succeeded",
      error: null,
      failedPage: null,
      lastAccessed: 0,
      invalidated: false,
      requestId: null,
      scrollIndex: 0,
      ...overrides,
    },
  };
}

describe("selectActiveFileListParams", () => {
  const filter = { tagIds: ["t1"] };

  it("reads every folder as the root while a filter is applied", () => {
    expect(selectActiveFileListParams(stateWith({ folderId: "all", filter }))).toMatchObject({
      folderId: null,
      filter,
    });
  });

  it("keeps folder navigation under a filter", () => {
    expect(selectActiveFileListParams(stateWith({ folderId: "f1", filter }))).toMatchObject({
      folderId: "f1",
      filter,
    });
  });

  it("spans every folder for Shared With Me without a filter", () => {
    expect(
      selectActiveFileListParams(stateWith({ viewScope: "shared", folderId: "f1" })),
    ).toMatchObject({ folderId: "all", viewScope: "shared", filter: null });
  });

  it("keeps a filtered Shared With Me inside the current folder", () => {
    expect(
      selectActiveFileListParams(stateWith({ viewScope: "shared", folderId: "f1", filter })),
    ).toMatchObject({ folderId: "f1", viewScope: "shared" });
  });

  it("keeps the current folder for the personal and organization scopes", () => {
    for (const viewScope of ["personal", "organization", "all"] as const) {
      expect(selectActiveFileListParams(stateWith({ viewScope, folderId: "f1" }))).toMatchObject({
        folderId: "f1",
        viewScope,
        sortBy: "updated_at",
        sortOrder: "desc",
        filter: null,
      });
    }
    expect(selectActiveFileListParams(stateWith({ viewScope: "personal" })).folderId).toBeNull();
  });
});

describe("recent files", () => {
  it("loads while nothing is shown yet and keeps shown rows through a refetch", () => {
    expect(selectRecentFilesLoading(stateWith({}))).toBe(true);
    expect(selectRecentFilesLoading(stateWith({}, recentList({ status: "loading" })))).toBe(true);
    expect(
      selectRecentFilesLoading(stateWith({}, recentList({ status: "loading", ids: ["a"] }))),
    ).toBe(false);
  });

  it("asks for a refetch when the list is missing or marked stale", () => {
    expect(selectRecentFilesStale(stateWith({}))).toBe(true);
    expect(selectRecentFilesStale(stateWith({}, recentList({ invalidated: true })))).toBe(true);
    expect(selectRecentFilesStale(stateWith({}, recentList({})))).toBe(false);
    expect(selectRecentFilesStale(stateWith({}, recentList({ status: "failed" })))).toBe(false);
  });
});
