import { configureStore, type UnknownAction } from "@reduxjs/toolkit";
import { create } from "@bufbuild/protobuf";
import { ListTrashResponseSchema } from "@uniffy/proto/files/v1/files_pb";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RootState } from "@/app/store";
import {
  clearTrash,
  fetchMoreTrash,
  fetchTrash,
  setTrashFolderId,
  TRASH_PAGE_SIZE,
  trashReducer,
  type TrashState,
} from "@/features/files/store/trashSlice";

const { listTrash } = vi.hoisted(() => ({ listTrash: vi.fn() }));
vi.mock("@/features/files/api/filesApi", () => ({ filesApi: { listTrash } }));

function makeStore() {
  const initial = { auth: { currentOrganizationId: "org" } } as unknown as RootState;
  return configureStore({
    reducer: (state: RootState = initial, action: UnknownAction): RootState => ({
      ...state,
      trash: trashReducer(state.trash, action),
    }),
  });
}

function page(
  folders: string[],
  files: string[],
  fields: { nextCursor?: string; path?: string[] } = {},
) {
  return create(ListTrashResponseSchema, {
    folders: folders.map((id) => ({ id, name: id, isDeleted: true })),
    files: files.map((id) => ({ id, filename: id, isDeleted: true })),
    path: (fields.path ?? []).map((id) => ({ id, name: id, isDeleted: true })),
    folderSummaries: Object.fromEntries(
      folders.map((id) => [id, { itemCount: 2, sizeBytes: 10n }]),
    ),
    nextCursor: fields.nextCursor,
  });
}

afterEach(() => {
  vi.resetAllMocks();
});

describe("trashSlice", () => {
  it("clears rendered trash items before their bytes are removed", () => {
    const state = {
      ...trashReducer(undefined, { type: "init" }),
      files: [{ id: "file-1" }],
      folders: [{ id: "folder-1" }],
      currentFolderId: "folder-1",
    } as TrashState;

    expect(trashReducer(state, clearTrash())).toMatchObject({
      files: [],
      folders: [],
      currentFolderId: null,
      status: "succeeded",
    });
  });

  it("loads a level a page at a time and appends what follows", async () => {
    listTrash
      .mockResolvedValueOnce(page(["d1"], ["f1"], { nextCursor: "c2" }))
      .mockResolvedValueOnce(page([], ["f1", "f2"]));
    const store = makeStore();

    await store.dispatch(fetchTrash());
    await store.dispatch(fetchMoreTrash());
    await store.dispatch(fetchMoreTrash());

    expect(listTrash).toHaveBeenCalledTimes(2);
    expect(listTrash.mock.calls[0][0]).toMatchObject({
      organizationId: "org",
      folderId: undefined,
      cursor: undefined,
      pageSize: TRASH_PAGE_SIZE,
    });
    expect(listTrash.mock.calls[1][0].cursor).toBe("c2");
    const trash = store.getState().trash;
    expect(trash.folders.map((f) => f.id)).toEqual(["d1"]);
    expect(trash.files.map((f) => f.id)).toEqual(["f1", "f2"]);
    expect(trash.summaries.d1).toEqual({ itemCount: 2, sizeBytes: 10 });
    expect(trash.nextCursor).toBeNull();
  });

  it("opens a trashed folder with its path and drops the previous level", async () => {
    listTrash
      .mockResolvedValueOnce(page(["d1"], []))
      .mockResolvedValueOnce(page([], ["inside"], { path: ["d1"] }));
    const store = makeStore();
    await store.dispatch(fetchTrash());

    store.dispatch(setTrashFolderId("d1"));
    expect(store.getState().trash.folders).toEqual([]);
    await store.dispatch(fetchTrash());

    expect(listTrash.mock.calls[1][0].folderId).toBe("d1");
    expect(store.getState().trash.path.map((f) => f.id)).toEqual(["d1"]);
    expect(store.getState().trash.files.map((f) => f.id)).toEqual(["inside"]);
  });

  it("drops an answer for a level the page has already left", async () => {
    let answer!: (value: ReturnType<typeof page>) => void;
    listTrash.mockReturnValueOnce(new Promise((done) => (answer = done)));
    const store = makeStore();
    const loading = store.dispatch(fetchTrash());

    store.dispatch(setTrashFolderId("d1"));
    answer(page(["stale"], []));
    await loading;

    expect(store.getState().trash.folders).toEqual([]);
  });

  it("retries a failed later page", async () => {
    listTrash
      .mockResolvedValueOnce(page([], ["f1"], { nextCursor: "c2" }))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(page([], ["f2"]));
    const store = makeStore();
    await store.dispatch(fetchTrash());

    await store.dispatch(fetchMoreTrash());
    expect(store.getState().trash).toMatchObject({ status: "failed", failedPage: "next" });
    await store.dispatch(fetchMoreTrash());

    expect(store.getState().trash.files.map((f) => f.id)).toEqual(["f1", "f2"]);
  });
});
