import { configureStore, type UnknownAction } from "@reduxjs/toolkit";
import { create, type MessageInitShape } from "@bufbuild/protobuf";
import {
  FileSchema,
  FileSortField,
  FileViewScope,
  ListFilesResponseSchema,
  type ListFilesResponse,
} from "@uniffy/proto/files/v1/files_pb";
import { AccessMode } from "@uniffy/proto/common/v1/common_pb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RootState } from "@/app/store";
import {
  filesReducer,
  invalidateFileLists,
  leaveActiveFileList,
} from "@/features/files/store/filesSlice";
import { fetchFilesPage, listFolderFiles, moveItems } from "@/features/files/store/filesThunks";
import {
  ensureFileList,
  fetchNextFilesPage,
  openFileList,
  projectUploadedFile,
  refreshActiveFileList,
  retryFileList,
} from "@/features/files/store/fileListThunks";
import {
  FILE_LIST_IDLE_MS,
  fileListKey,
  RECENT_FILES_LIST,
  type FileListParams,
} from "@/features/files/store/fileLists";

const { listFiles, moveItemsApi } = vi.hoisted(() => ({
  listFiles: vi.fn(),
  moveItemsApi: vi.fn(),
}));
vi.mock("@/features/files/api/filesApi", () => ({
  filesApi: { listFiles, moveItems: moveItemsApi },
}));

const ROOT: FileListParams = {
  folderId: null,
  viewScope: "all",
  sortBy: "updated_at",
  sortOrder: "desc",
  filter: null,
};
const ROOT_KEY = fileListKey(ROOT);
const T0 = new Date("2026-12-13T10:00:00Z").getTime();

function makeStore() {
  const initial = {
    auth: { currentOrganizationId: "org", user: { id: "me" } },
  } as unknown as RootState;
  return configureStore({
    reducer: (state: RootState = initial, action: UnknownAction): RootState => ({
      ...state,
      files: filesReducer(state.files, action),
    }),
  });
}

function protoFile(id: string, fields: MessageInitShape<typeof FileSchema> = {}) {
  return create(FileSchema, { id, organizationId: "org", ownerId: "me", ...fields });
}

function page(ids: string[], fields: { totalCount?: number; nextCursor?: string } = {}) {
  return create(ListFilesResponseSchema, { files: ids.map((id) => protoFile(id)), ...fields });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeEach(() => {
  listFiles.mockReset();
  moveItemsApi.mockReset();
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(T0);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("fetchFilesPage", () => {
  it("sends the list's folder, scope, sort and filter to the server", async () => {
    listFiles.mockResolvedValue(page([]));
    const store = makeStore();

    await store.dispatch(
      fetchFilesPage({
        params: {
          folderId: "f1",
          viewScope: "personal",
          sortBy: "filename",
          sortOrder: "asc",
          filter: { tagIds: ["t1"], extensions: ["PDF"] },
        },
      }),
    );

    expect(listFiles).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: "org",
        folderId: "f1",
        viewScope: FileViewScope.PERSONAL,
        sortField: FileSortField.FILENAME,
        sortOrder: "asc",
        cursor: undefined,
        pageSize: 100,
        filter: expect.objectContaining({ tagIds: ["t1"], extensions: ["pdf"] }),
      }),
    );
  });

  it("chains cursors page by page and refuses a cursor the list did not hand out", async () => {
    listFiles
      .mockResolvedValueOnce(page(["a", "b"], { totalCount: 5, nextCursor: "after-b" }))
      .mockResolvedValueOnce(page(["c", "d"], { nextCursor: "after-d" }))
      .mockResolvedValueOnce(page(["e"]));
    const store = makeStore();

    await store.dispatch(openFileList(ROOT));
    await store.dispatch(fetchNextFilesPage(ROOT_KEY));
    await store.dispatch(fetchFilesPage({ params: ROOT, cursor: "made-up" }));
    await store.dispatch(fetchNextFilesPage(ROOT_KEY));
    await store.dispatch(fetchNextFilesPage(ROOT_KEY));

    expect(listFiles.mock.calls.map(([request]) => request.cursor)).toEqual([
      undefined,
      "after-b",
      "after-d",
    ]);
    expect(store.getState().files.lists[ROOT_KEY]).toMatchObject({
      ids: ["a", "b", "c", "d", "e"],
      totalCount: 5,
      nextCursor: null,
    });
  });

  it("asks for one next page at a time", async () => {
    const next = deferred<ListFilesResponse>();
    listFiles
      .mockResolvedValueOnce(page(["a"], { nextCursor: "after-a" }))
      .mockReturnValueOnce(next.promise);
    const store = makeStore();
    await store.dispatch(openFileList(ROOT));

    const first = store.dispatch(fetchNextFilesPage(ROOT_KEY));
    const second = store.dispatch(fetchNextFilesPage(ROOT_KEY));
    next.resolve(page(["b"]));
    await Promise.all([first, second]);

    expect(listFiles).toHaveBeenCalledTimes(2);
    expect(store.getState().files.lists[ROOT_KEY].ids).toEqual(["a", "b"]);
  });

  it("leaves a failed next page to an explicit retry, which repeats that page", async () => {
    listFiles
      .mockResolvedValueOnce(page(["a"], { totalCount: 2, nextCursor: "after-a" }))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(page(["b"]));
    const store = makeStore();
    await store.dispatch(openFileList(ROOT));

    await store.dispatch(fetchNextFilesPage(ROOT_KEY));
    expect(store.getState().files.lists[ROOT_KEY]).toMatchObject({
      status: "failed",
      failedPage: "next",
      ids: ["a"],
    });
    await store.dispatch(fetchNextFilesPage(ROOT_KEY));
    expect(listFiles).toHaveBeenCalledTimes(2);

    await store.dispatch(retryFileList(ROOT_KEY));
    expect(listFiles.mock.calls.map(([request]) => request.cursor)).toEqual([
      undefined,
      "after-a",
      "after-a",
    ]);
    expect(store.getState().files.lists[ROOT_KEY]).toMatchObject({
      status: "succeeded",
      failedPage: null,
      ids: ["a", "b"],
    });
  });

  it("retries a failed first page from the top even when older rows are still shown", async () => {
    listFiles
      .mockResolvedValueOnce(page(["a"], { nextCursor: "after-a" }))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(page(["z"], { totalCount: 1 }));
    const store = makeStore();
    await store.dispatch(openFileList(ROOT));
    await store.dispatch(refreshActiveFileList());
    expect(store.getState().files.lists[ROOT_KEY].failedPage).toBe("first");

    await store.dispatch(retryFileList(ROOT_KEY));

    expect(listFiles.mock.lastCall?.[0].cursor).toBeUndefined();
    expect(store.getState().files.lists[ROOT_KEY].ids).toEqual(["z"]);
  });

  it("drops a slow first page once a newer request for the same list answered", async () => {
    const slow = deferred<ListFilesResponse>();
    listFiles.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(page(["new"]));
    const store = makeStore();

    const stale = store.dispatch(fetchFilesPage({ params: ROOT }));
    await store.dispatch(fetchFilesPage({ params: ROOT }));
    slow.resolve(page(["old"]));
    await stale;

    expect(store.getState().files.lists[ROOT_KEY].ids).toEqual(["new"]);
    expect(store.getState().files.filesById).not.toHaveProperty("old");
  });
});

describe("openFileList", () => {
  it("reuses a fresh list and refetches its first page after ten idle minutes", async () => {
    const other: FileListParams = { ...ROOT, sortBy: "filename" };
    listFiles.mockResolvedValue(page(["a"], { nextCursor: "after-a" }));
    const store = makeStore();

    await store.dispatch(openFileList(ROOT));
    await store.dispatch(fetchNextFilesPage(ROOT_KEY));
    await store.dispatch(openFileList(other));
    expect(listFiles).toHaveBeenCalledTimes(3);

    vi.setSystemTime(T0 + FILE_LIST_IDLE_MS);
    await store.dispatch(openFileList(ROOT));
    expect(listFiles).toHaveBeenCalledTimes(3);
    expect(store.getState().files.activeListKey).toBe(ROOT_KEY);

    await store.dispatch(openFileList(other));
    vi.setSystemTime(T0 + 2 * FILE_LIST_IDLE_MS + 1);
    listFiles.mockResolvedValue(page(["fresh"], { totalCount: 1 }));
    await store.dispatch(openFileList(ROOT));

    expect(listFiles).toHaveBeenCalledTimes(4);
    expect(listFiles.mock.lastCall?.[0].cursor).toBeUndefined();
    expect(store.getState().files.lists[ROOT_KEY].ids).toEqual(["fresh"]);
  });

  it("refetches an invalidated list on re-entry", async () => {
    listFiles.mockResolvedValue(page(["a"]));
    const store = makeStore();
    await store.dispatch(openFileList(ROOT));

    store.dispatch(invalidateFileLists());
    await store.dispatch(openFileList(ROOT));

    expect(listFiles).toHaveBeenCalledTimes(2);
    expect(store.getState().files.lists[ROOT_KEY].invalidated).toBe(false);
  });

  it("does not start a second first page while one is in flight", async () => {
    const first = deferred<ListFilesResponse>();
    listFiles.mockReturnValueOnce(first.promise);
    const store = makeStore();

    const opening = store.dispatch(openFileList(ROOT));
    await store.dispatch(openFileList(ROOT));
    first.resolve(page(["a"]));
    await opening;

    expect(listFiles).toHaveBeenCalledTimes(1);
  });
});

describe("callers", () => {
  it("loads the dashboard's recent files once as a single small page", async () => {
    listFiles.mockResolvedValue(page(["a"], { nextCursor: "more" }));
    const store = makeStore();

    await store.dispatch(ensureFileList(RECENT_FILES_LIST, 50));
    await store.dispatch(ensureFileList(RECENT_FILES_LIST, 50));

    expect(listFiles).toHaveBeenCalledTimes(1);
    expect(listFiles.mock.calls[0][0]).toMatchObject({ folderId: "all", pageSize: 50 });
    expect(store.getState().files.activeListKey).toBeNull();
  });

  it("refetches the shown list after a move and leaves the others stale", async () => {
    const folder: FileListParams = { ...ROOT, folderId: "f1" };
    listFiles.mockResolvedValue(page(["a"]));
    moveItemsApi.mockResolvedValue({
      success: true,
      message: "",
      filesMoved: 1,
      foldersMoved: 0,
    });
    const store = makeStore();
    await store.dispatch(openFileList(folder));
    await store.dispatch(openFileList(ROOT));

    await store.dispatch(moveItems({ fileIds: ["a"], targetFolderId: "f2" }));
    await store.dispatch(refreshActiveFileList());

    const { lists } = store.getState().files;
    expect(listFiles).toHaveBeenCalledTimes(3);
    expect(lists[ROOT_KEY].invalidated).toBe(false);
    expect(lists[fileListKey(folder)].invalidated).toBe(true);
  });

  it("puts an upload into the shown newest-first list without a refetch", async () => {
    listFiles.mockResolvedValue(page(["a"], { totalCount: 1 }));
    const store = makeStore();
    await store.dispatch(openFileList(ROOT));

    store.dispatch(projectUploadedFile(protoFile("up", { accessMode: AccessMode.OWNER_ONLY })));
    await vi.runAllTimersAsync();

    expect(listFiles).toHaveBeenCalledTimes(1);
    expect(store.getState().files.lists[ROOT_KEY]).toMatchObject({
      ids: ["up", "a"],
      totalCount: 2,
    });
  });

  it("collapses a burst of uploads the shown list cannot place into one refetch", async () => {
    const byName: FileListParams = { ...ROOT, sortBy: "filename", sortOrder: "asc" };
    listFiles.mockResolvedValue(page(["a"]));
    const store = makeStore();
    await store.dispatch(openFileList(byName));

    store.dispatch(projectUploadedFile(protoFile("u1")));
    store.dispatch(projectUploadedFile(protoFile("u2")));
    store.dispatch(projectUploadedFile(protoFile("u3")));
    listFiles.mockResolvedValue(page(["a", "u1", "u2", "u3"]));
    await vi.runAllTimersAsync();

    expect(listFiles).toHaveBeenCalledTimes(2);
    expect(store.getState().files.lists[fileListKey(byName)]).toMatchObject({
      ids: ["a", "u1", "u2", "u3"],
      invalidated: false,
    });
  });

  it("lists every page of each folder for an archive without caching the rows", async () => {
    listFiles.mockImplementation(async (request: { folderId: string; cursor?: string }) => {
      if (request.folderId === "f1" && !request.cursor) {
        return page(["a"], { nextCursor: "after-a" });
      }
      if (request.folderId === "f1") return page(["b"]);
      return page(["c"]);
    });
    const store = makeStore();

    const result = await store.dispatch(listFolderFiles(["f1", "f2"]));

    // Folder order, whatever order the answers came in.
    expect(result.payload).toEqual([
      { id: "a", filename: "", folderId: undefined },
      { id: "b", filename: "", folderId: undefined },
      { id: "c", filename: "", folderId: undefined },
    ]);
    const cursorsOf = (folderId: string) =>
      listFiles.mock.calls
        .filter(([request]) => request.folderId === folderId)
        .map(([request]) => request.cursor);
    expect(cursorsOf("f1")).toEqual([undefined, "after-a"]);
    expect(cursorsOf("f2")).toEqual([undefined]);
    expect(store.getState().files.filesById).toEqual({});
  });

  it("lists a few folders of an archive at a time", async () => {
    const answers = new Map<string, ReturnType<typeof deferred<ListFilesResponse>>>();
    listFiles.mockImplementation((request: { folderId: string }) => {
      const answer = deferred<ListFilesResponse>();
      answers.set(request.folderId, answer);
      return answer.promise;
    });
    const store = makeStore();
    const folders = ["f1", "f2", "f3", "f4", "f5", "f6"];

    const listing = store.dispatch(listFolderFiles(folders));
    await vi.waitFor(() => expect(listFiles).toHaveBeenCalledTimes(4));
    answers.get("f2")?.resolve(page(["b"]));
    await vi.waitFor(() => expect(listFiles).toHaveBeenCalledTimes(5));
    for (const folderId of folders) {
      await vi.waitFor(() => expect(answers.has(folderId)).toBe(true));
      answers.get(folderId)?.resolve(page([`in-${folderId}`]));
    }
    const result = await listing;

    expect((result.payload as { id: string }[]).map((entry) => entry.id)).toEqual([
      "in-f1",
      "b",
      "in-f3",
      "in-f4",
      "in-f5",
      "in-f6",
    ]);
  });
});

describe("refresh", () => {
  const ids = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, index) => `${prefix}${index}`);

  it("walks the shown list back down to its loaded depth and replaces it in one write", async () => {
    listFiles
      .mockResolvedValueOnce(page(ids("a", 100), { totalCount: 450, nextCursor: "p2" }))
      .mockResolvedValueOnce(page(ids("b", 100), { nextCursor: "p3" }))
      .mockResolvedValueOnce(page(ids("c", 100), { nextCursor: "p4" }));
    const store = makeStore();
    await store.dispatch(openFileList(ROOT));
    await store.dispatch(fetchNextFilesPage(ROOT_KEY));
    await store.dispatch(fetchNextFilesPage(ROOT_KEY));
    expect(store.getState().files.lists[ROOT_KEY].ids).toHaveLength(300);

    const second = deferred<ListFilesResponse>();
    listFiles
      .mockResolvedValueOnce(page(ids("n", 200), { totalCount: 451, nextCursor: "q2" }))
      .mockReturnValueOnce(second.promise);
    const refreshing = store.dispatch(refreshActiveFileList());
    await vi.waitFor(() => expect(listFiles).toHaveBeenCalledTimes(5));
    // The rows on screen stay until the whole depth is back.
    expect(store.getState().files.lists[ROOT_KEY].ids).toHaveLength(300);
    second.resolve(page(ids("m", 100), { nextCursor: "q3" }));
    await refreshing;

    const refreshCalls = listFiles.mock.calls.slice(3).map(([request]) => request);
    expect(refreshCalls.map((request) => [request.cursor, request.pageSize])).toEqual([
      [undefined, 200],
      ["q2", 100],
    ]);
    expect(store.getState().files.lists[ROOT_KEY]).toMatchObject({
      totalCount: 451,
      nextCursor: "q3",
      status: "succeeded",
    });
    expect(store.getState().files.lists[ROOT_KEY].ids).toHaveLength(300);
  });

  it("refreshes nothing once the Files page has gone away", async () => {
    listFiles.mockResolvedValue(page(["a"]));
    const store = makeStore();
    await store.dispatch(openFileList(ROOT));
    store.dispatch(leaveActiveFileList(T0));

    await store.dispatch(refreshActiveFileList());

    expect(listFiles).toHaveBeenCalledTimes(1);
  });

  it("reloads from the top when the server refuses the cursor of a later page", async () => {
    listFiles
      .mockResolvedValueOnce(page(["a"], { totalCount: 2, nextCursor: "after-a" }))
      .mockRejectedValueOnce(new Error("[invalid_argument] cursor: does not match this listing"))
      .mockResolvedValueOnce(page(["a", "b"], { totalCount: 2 }));
    const store = makeStore();
    await store.dispatch(openFileList(ROOT));
    await store.dispatch(fetchNextFilesPage(ROOT_KEY));

    await store.dispatch(retryFileList(ROOT_KEY));

    expect(listFiles.mock.lastCall?.[0].cursor).toBeUndefined();
    expect(store.getState().files.lists[ROOT_KEY]).toMatchObject({
      ids: ["a", "b"],
      status: "succeeded",
    });
  });
});
