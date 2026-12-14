import { describe, expect, it } from "vitest";
import type { UnknownAction } from "@reduxjs/toolkit";
import { AccessMode, ContentRole } from "@uniffy/proto/common/v1/common_pb";
import {
  addUploadedFile,
  cacheEditedFile,
  deleteFile,
  fetchFilesPage,
  filesReducer,
  invalidateFileLists,
  leaveActiveFileList,
  removeFile,
  restoreFile,
  setActiveFileList,
  setCurrentFile,
  setFile,
  setFileListScrollIndex,
  toggleFileSelection,
  type FilesState,
} from "../filesSlice";
import { moveItems, updateFile, type FilesPage, type SerializedFile } from "../filesThunks";
import { deleteFolder } from "../filesTreeThunks";
import { fileListKey, MAX_CACHED_FILES, type FileListParams } from "../fileLists";

const ROOT: FileListParams = {
  folderId: null,
  viewScope: "all",
  sortBy: "updated_at",
  sortOrder: "desc",
  filter: null,
};
const ROOT_KEY = fileListKey(ROOT);

function file(id: string, overrides: Partial<SerializedFile> = {}): SerializedFile {
  return {
    id,
    urn: `urn:uniffy:content:FILE:${id}`,
    organizationId: "org-1",
    ownerId: "user-1",
    accessMode: AccessMode.OWNER_ONLY,
    baselineRole: null,
    userRole: ContentRole.VIEWER,
    filename: `${id}.txt`,
    originalFilename: `${id}.txt`,
    mimeType: "text/plain",
    sizeBytes: 1,
    folderId: undefined,
    tagIds: [],
    description: undefined,
    version: 1,
    extractionStatus: 0,
    transcodeStatus: 0,
    playbackStatus: 0,
    isDeleted: false,
    createdAt: undefined,
    updatedAt: undefined,
    deletedAt: undefined,
    groupIds: [],
    ownerInfo: undefined,
    metadata: undefined,
    ...overrides,
  };
}

function page(ids: string[], fields: Partial<FilesPage> = {}): FilesPage {
  return {
    files: ids.map((id) => file(id)),
    nextCursor: null,
    totalCount: null,
    totalCountCapped: false,
    fetchedAt: 1000,
    ...fields,
  };
}

type PageArg = { params: FileListParams; cursor?: string; pageSize?: number };

/** Runs one fetchFilesPage request through pending and fulfilled. */
function loadPage(
  state: FilesState | undefined,
  requestId: string,
  arg: PageArg,
  result: FilesPage,
): FilesState {
  const pending = filesReducer(state, fetchFilesPage.pending(requestId, arg));
  return filesReducer(pending, fetchFilesPage.fulfilled(result, requestId, arg));
}

function reduce(state: FilesState | undefined, ...actions: UnknownAction[]): FilesState {
  return actions.reduce<FilesState>(
    (current, action) => filesReducer(current, action),
    filesReducer(state, { type: "init" }),
  );
}

describe("fetchFilesPage reducers", () => {
  it("replaces ids on a first page and appends cursor pages, keeping the first total", () => {
    let state = loadPage(
      undefined,
      "r1",
      { params: ROOT },
      page(["a", "b"], { totalCount: 3, nextCursor: "c1" }),
    );
    expect(state.lists[ROOT_KEY]).toMatchObject({
      ids: ["a", "b"],
      totalCount: 3,
      nextCursor: "c1",
      status: "succeeded",
      lastAccessed: 1000,
    });

    state = loadPage(state, "r2", { params: ROOT, cursor: "c1" }, page(["b", "c"]));
    expect(state.lists[ROOT_KEY]).toMatchObject({
      ids: ["a", "b", "c"],
      totalCount: 3,
      nextCursor: null,
    });
    expect(Object.keys(state.filesById).sort()).toEqual(["a", "b", "c"]);

    state = loadPage(state, "r3", { params: ROOT }, page(["z"], { totalCount: 1 }));
    expect(state.lists[ROOT_KEY].ids).toEqual(["z"]);
    expect(state.lists[ROOT_KEY].totalCount).toBe(1);
  });

  it("marks a cursor page as loading more and keeps the loaded rows", () => {
    let state = loadPage(undefined, "r1", { params: ROOT }, page(["a"], { nextCursor: "c1" }));
    state = filesReducer(state, fetchFilesPage.pending("r2", { params: ROOT, cursor: "c1" }));
    expect(state.lists[ROOT_KEY]).toMatchObject({ status: "loadingMore", ids: ["a"] });
  });

  it("ignores a page a newer first page has overtaken", () => {
    let state = loadPage(undefined, "r1", { params: ROOT }, page(["a"], { nextCursor: "c1" }));
    const cursorArg = { params: ROOT, cursor: "c1" };
    state = filesReducer(state, fetchFilesPage.pending("old-cursor", cursorArg));
    state = filesReducer(state, fetchFilesPage.pending("fresh", { params: ROOT }));

    state = filesReducer(state, fetchFilesPage.fulfilled(page(["stale"]), "old-cursor", cursorArg));
    expect(state.lists[ROOT_KEY].ids).toEqual(["a"]);
    expect(state.filesById).not.toHaveProperty("stale");

    state = filesReducer(
      state,
      fetchFilesPage.fulfilled(page(["b"], { totalCount: 1 }), "fresh", { params: ROOT }),
    );
    expect(state.lists[ROOT_KEY].ids).toEqual(["b"]);
  });

  it("ignores a response for a list that no longer exists", () => {
    let state = filesReducer(undefined, fetchFilesPage.pending("r1", { params: ROOT }));
    state = { ...state, lists: {} };
    state = filesReducer(state, fetchFilesPage.fulfilled(page(["a"]), "r1", { params: ROOT }));
    expect(state.lists).toEqual({});
    expect(state.filesById).toEqual({});
  });

  it("records a failure only for the latest request", () => {
    let state = filesReducer(undefined, fetchFilesPage.pending("r1", { params: ROOT }));
    state = filesReducer(state, fetchFilesPage.pending("r2", { params: ROOT }));
    state = filesReducer(
      state,
      fetchFilesPage.rejected(null, "r1", { params: ROOT }, "[unavailable] down"),
    );
    expect(state.lists[ROOT_KEY].status).toBe("loading");
    state = filesReducer(
      state,
      fetchFilesPage.rejected(null, "r2", { params: ROOT }, "[unavailable] down"),
    );
    expect(state.lists[ROOT_KEY]).toMatchObject({
      status: "failed",
      error: "[unavailable] down",
      failedPage: "first",
    });
  });
});

describe("scroll index", () => {
  it("keeps the row a list was left on per list and drops it with a new first page", () => {
    const folder: FileListParams = { ...ROOT, folderId: "f1" };
    let state = loadPage(undefined, "r1", { params: ROOT }, page(["a", "b", "c"]));
    state = loadPage(state, "r2", { params: folder }, page(["d"]));

    state = filesReducer(state, setFileListScrollIndex({ key: ROOT_KEY, index: 2 }));
    state = filesReducer(state, setFileListScrollIndex({ key: "evicted", index: 9 }));
    expect(state.lists[ROOT_KEY].scrollIndex).toBe(2);
    expect(state.lists[fileListKey(folder)].scrollIndex).toBe(0);
    expect(state.lists).not.toHaveProperty("evicted");

    state = loadPage(state, "r3", { params: ROOT, cursor: undefined }, page(["z"]));
    expect(state.lists[ROOT_KEY].scrollIndex).toBe(0);
  });
});

describe("list membership", () => {
  const folder: FileListParams = { ...ROOT, folderId: "f1" };

  function twoLists(): FilesState {
    let state = loadPage(undefined, "r1", { params: ROOT }, page(["a", "b"], { totalCount: 2 }));
    state = loadPage(state, "r2", { params: folder }, page(["b"], { totalCount: 1 }));
    return state;
  }

  it("takes a revoked file out of the cache, every list and the selection", () => {
    let state = twoLists();
    state = reduce(state, setCurrentFile("b"), toggleFileSelection("b"), removeFile("b"));

    expect(state.filesById).not.toHaveProperty("b");
    expect(state.lists[ROOT_KEY]).toMatchObject({ ids: ["a"], totalCount: 1 });
    expect(state.lists[fileListKey(folder)]).toMatchObject({ ids: [], totalCount: 0 });
    expect(state.currentFileId).toBeNull();
    expect(state.selectedFileIds).toEqual([]);
  });

  it("drops a trashed file from lists but keeps its row marked deleted", () => {
    let state = twoLists();
    state = reduce(
      state,
      deleteFile.fulfilled({ fileId: "b", permanent: false }, "d1", { fileId: "b" }),
    );

    expect(state.filesById.b.isDeleted).toBe(true);
    expect(state.lists[ROOT_KEY].ids).toEqual(["a"]);
    expect(state.lists[fileListKey(folder)].ids).toEqual([]);
  });

  it("removes a permanently deleted file everywhere", () => {
    let state = twoLists();
    state = reduce(
      state,
      deleteFile.fulfilled({ fileId: "a", permanent: true }, "d1", { fileId: "a" }),
    );
    expect(state.filesById).not.toHaveProperty("a");
    expect(state.lists[ROOT_KEY].ids).toEqual(["b"]);
  });

  it("marks lists that may hold a restored file stale and leaves other folders alone", () => {
    let state = twoLists();
    state = reduce(state, restoreFile.fulfilled(file("c"), "x", "c"));

    expect(state.lists[ROOT_KEY].invalidated).toBe(true);
    expect(state.lists[fileListKey(folder)].invalidated).toBe(false);
    expect(state.filesById.c).toBeDefined();
  });

  it("marks every list stale after a move", () => {
    let state = twoLists();
    state = reduce(
      state,
      moveItems.fulfilled({ success: true, message: "", filesMoved: 1, foldersMoved: 0 }, "m1", {
        fileIds: ["b"],
      }),
    );
    expect(Object.values(state.lists).every((list) => list.invalidated)).toBe(true);
  });

  it("puts an upload at the head of a newest-first list in its folder", () => {
    let state = twoLists();
    state = reduce(state, addUploadedFile({ file: file("new"), userId: "user-1" }));

    expect(state.lists[ROOT_KEY]).toMatchObject({ ids: ["new", "a", "b"], totalCount: 3 });
    expect(state.lists[fileListKey(folder)].ids).toEqual(["b"]);
    expect(state.filesById.new).toBeDefined();
  });

  it("takes a new version without placing it again or counting it twice", () => {
    const byCreated: FileListParams = { ...ROOT, folderId: "all", sortBy: "created_at" };
    let state = loadPage(
      undefined,
      "r1",
      { params: byCreated },
      page(["a"], { totalCount: 7, nextCursor: "c1" }),
    );
    // The editor that saves a version has the row open, so the cache knows its old state.
    state = reduce(
      state,
      setFile(file("deep", { version: 1, updatedAt: { seconds: 10, nanos: 0 } })),
      cacheEditedFile(file("deep", { version: 2, updatedAt: { seconds: 50, nanos: 0 } })),
    );

    expect(state.lists[fileListKey(byCreated)]).toMatchObject({
      ids: ["a"],
      totalCount: 7,
      invalidated: false,
    });
    expect(state.filesById.deep.version).toBe(2);
  });

  describe("after an edit", () => {
    const byName: FileListParams = { ...ROOT, sortBy: "filename", sortOrder: "asc" };
    const tagged: FileListParams = { ...ROOT, filter: { tagIds: ["t1"] } };

    function editable(): FilesState {
      const state = loadPage(undefined, "r1", { params: byName }, page(["a", "b"]));
      return loadPage(
        state,
        "r2",
        { params: tagged },
        { ...page([]), files: [file("a", { tagIds: ["t1"] })] },
      );
    }

    it("marks a list sorted by name stale on a rename", () => {
      const state = reduce(
        editable(),
        updateFile.fulfilled(file("a", { tagIds: ["t1"], filename: "zeta.txt" }), "u1", {
          fileId: "a",
          filename: "zeta.txt",
        }),
      );
      expect(state.lists[fileListKey(byName)].invalidated).toBe(true);
    });

    it("marks a tag filtered list stale when the row loses the tag, and nothing else", () => {
      const state = reduce(
        editable(),
        updateFile.fulfilled(file("a", { tagIds: [] }), "u1", { fileId: "a", tagIds: [] }),
      );
      expect(state.lists[fileListKey(tagged)].invalidated).toBe(true);
      expect(state.lists[fileListKey(byName)].invalidated).toBe(false);
    });
  });

  it("marks lists over a trashed folder's subtree stale and leaves its parent alone", () => {
    let state = twoLists();
    const everywhere: FileListParams = { ...ROOT, folderId: "all" };
    state = loadPage(state, "r3", { params: everywhere }, page(["a", "b"]));

    state = reduce(
      state,
      deleteFolder.fulfilled(
        { folderId: "f1", subtreeFolderIds: ["f1"], filesDeleted: 1, foldersDeleted: 1 },
        "d1",
        { folderId: "f1", recursive: true },
      ),
    );

    expect(state.lists[ROOT_KEY].invalidated).toBe(false);
    expect(state.lists[fileListKey(folder)].invalidated).toBe(true);
    expect(state.lists[fileListKey(everywhere)].invalidated).toBe(true);
  });

  it("marks every list stale on invalidation", () => {
    let state = twoLists();
    state = reduce(state, invalidateFileLists());
    expect(Object.values(state.lists).every((list) => list.invalidated)).toBe(true);
  });
});

describe("setActiveFileList", () => {
  it("stamps the list it leaves and the list it enters", () => {
    const other: FileListParams = { ...ROOT, sortBy: "filename" };
    let state = loadPage(undefined, "r1", { params: ROOT }, page(["a"]));
    state = loadPage(state, "r2", { params: other }, page(["a"]));

    state = reduce(state, setActiveFileList({ key: ROOT_KEY, now: 5000 }));
    expect(state.activeListKey).toBe(ROOT_KEY);
    expect(state.lists[ROOT_KEY].lastAccessed).toBe(5000);

    state = reduce(state, setActiveFileList({ key: fileListKey(other), now: 9000 }));
    expect(state.lists[ROOT_KEY].lastAccessed).toBe(9000);
    expect(state.lists[fileListKey(other)].lastAccessed).toBe(9000);
  });
});

describe("cache cap", () => {
  function ids(prefix: string, count: number): string[] {
    return Array.from({ length: count }, (_, index) => `${prefix}${index}`);
  }

  it("evicts the least recently used list past the cap and keeps the active list whole", () => {
    // Active rows plus both side lists overshoot the cap by exactly one side list.
    const half = MAX_CACHED_FILES / 2 - 10;
    const idle: FileListParams = { ...ROOT, folderId: "idle" };
    const recent: FileListParams = { ...ROOT, folderId: "recent" };
    let state = loadPage(undefined, "r1", { params: idle }, page(ids("i", 20), { fetchedAt: 1 }));
    state = loadPage(state, "r2", { params: recent }, page(ids("r", 20), { fetchedAt: 2 }));
    state = reduce(state, setActiveFileList({ key: ROOT_KEY, now: 3 }));
    state = loadPage(state, "r3", { params: ROOT }, page(ids("a", half), { nextCursor: "c1" }));
    state = loadPage(
      state,
      "r4",
      { params: ROOT, cursor: "c1" },
      page(ids("b", half), { fetchedAt: 4 }),
    );

    expect(Object.keys(state.filesById)).toHaveLength(MAX_CACHED_FILES);
    expect(state.lists[ROOT_KEY].ids).toHaveLength(half * 2);
    expect(state.lists).not.toHaveProperty(fileListKey(idle));
    expect(state.filesById).not.toHaveProperty("i0");
    expect(state.lists[fileListKey(recent)].ids).toHaveLength(20);
    expect(state.filesById).toHaveProperty("r0");
    for (const id of state.lists[ROOT_KEY].ids) expect(state.filesById).toHaveProperty(id);
  });

  it("keeps a list it just wrote even when the shown list alone fills the cache", () => {
    const deep = MAX_CACHED_FILES - 10;
    const recent: FileListParams = { ...ROOT, folderId: "all" };
    let state = reduce(undefined, setActiveFileList({ key: ROOT_KEY, now: 1 }));
    state = loadPage(state, "r1", { params: ROOT }, page(ids("a", deep), { fetchedAt: 1 }));

    state = loadPage(state, "r2", { params: recent }, page(ids("r", 50), { fetchedAt: 2 }));

    expect(state.lists[ROOT_KEY].ids).toHaveLength(deep);
    expect(state.lists[fileListKey(recent)].ids).toHaveLength(50);
    for (const id of state.lists[fileListKey(recent)].ids) {
      expect(state.filesById).toHaveProperty(id);
    }
  });

  it("unpins the Files page list when the page goes away, so a fresh list can take its room", () => {
    const deep = MAX_CACHED_FILES - 10;
    const recent: FileListParams = { ...ROOT, folderId: "all" };
    let state = reduce(undefined, setActiveFileList({ key: ROOT_KEY, now: 1 }));
    state = loadPage(state, "r1", { params: ROOT }, page(ids("a", deep), { fetchedAt: 1 }));
    state = reduce(state, leaveActiveFileList(5));
    expect(state.activeListKey).toBeNull();

    state = loadPage(state, "r2", { params: recent }, page(ids("r", 50), { fetchedAt: 6 }));

    expect(state.lists).not.toHaveProperty(ROOT_KEY);
    expect(state.lists[fileListKey(recent)].ids).toHaveLength(50);
    expect(Object.keys(state.filesById).length).toBeLessThanOrEqual(MAX_CACHED_FILES);
  });

  it("keeps a list whose first page is still in flight", () => {
    const deep = MAX_CACHED_FILES - 10;
    const pending: FileListParams = { ...ROOT, folderId: "pending" };
    const recent: FileListParams = { ...ROOT, folderId: "all" };
    let state = loadPage(undefined, "r1", { params: ROOT }, page(ids("a", deep), { fetchedAt: 9 }));
    state = reduce(state, fetchFilesPage.pending("r2", { params: pending }));

    state = loadPage(state, "r3", { params: recent }, page(ids("r", 50), { fetchedAt: 10 }));

    expect(state.lists[fileListKey(pending)]).toMatchObject({ status: "loading", requestId: "r2" });
  });
});
