import { describe, expect, it } from "vitest";
import { timestampDate } from "@bufbuild/protobuf/wkt";
import { FileSortField, FileViewScope } from "@uniffy/proto/files/v1/files_pb";
import { AccessMode, ContentRole } from "@uniffy/proto/common/v1/common_pb";
import {
  evictFiles,
  FILE_LIST_IDLE_MS,
  fileListKey,
  filterCriteriaLimitError,
  filterCriteriaToProto,
  invalidateFolderLists,
  invalidateListsForEdit,
  listFilesRequest,
  listIsFresh,
  listRequestRefused,
  MAX_FILTER_TAGS,
  MAX_FILTER_VALUES,
  placementInList,
  restoredScrollIndex,
  type FileCacheState,
  type FileList,
  type FileListParams,
} from "@/features/files/store/fileLists";
import type { SerializedFile } from "@/features/files/store/filesThunks";

const ROOT: FileListParams = {
  folderId: null,
  viewScope: "all",
  sortBy: "updated_at",
  sortOrder: "desc",
  filter: null,
};

function file(id: string, overrides: Partial<SerializedFile> = {}): SerializedFile {
  return {
    id,
    urn: `urn:uniffy:content:FILE:${id}`,
    organizationId: "org",
    ownerId: "me",
    accessMode: AccessMode.OWNER_ONLY,
    baselineRole: null,
    userRole: ContentRole.OWNER,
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

function list(params: FileListParams, overrides: Partial<FileList> = {}): FileList {
  return {
    params,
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
  };
}

describe("fileListKey", () => {
  it("gives equal filters one key whatever their order, casing or empty fields", () => {
    const a = fileListKey({
      ...ROOT,
      filter: { extensions: ["PDF", "docx"], tagIds: ["t2", "t1"], ownerIds: [] },
    });
    const b = fileListKey({
      ...ROOT,
      filter: { tagIds: ["t1", "t2", "t1"], extensions: ["docx", "pdf"] },
    });
    expect(a).toBe(b);
  });

  it("separates folder, scope, sort, order and filter", () => {
    const keys = new Set([
      fileListKey(ROOT),
      fileListKey({ ...ROOT, folderId: "all" }),
      fileListKey({ ...ROOT, folderId: "f1" }),
      fileListKey({ ...ROOT, viewScope: "shared" }),
      fileListKey({ ...ROOT, sortBy: "filename" }),
      fileListKey({ ...ROOT, sortOrder: "asc" }),
      fileListKey({ ...ROOT, filter: { mimeCategories: ["image"] } }),
    ]);
    expect(keys.size).toBe(7);
  });
});

describe("listFilesRequest", () => {
  it("sends root as an unset folder and maps scope and sort onto the proto enums", () => {
    expect(
      listFilesRequest(
        "org",
        { ...ROOT, viewScope: "organization", sortBy: "size_bytes", sortOrder: "asc" },
        { cursor: "c1", pageSize: 100 },
      ),
    ).toEqual({
      organizationId: "org",
      folderId: undefined,
      viewScope: FileViewScope.ORGANIZATION,
      sortField: FileSortField.SIZE,
      sortOrder: "asc",
      filter: undefined,
      cursor: "c1",
      pageSize: 100,
    });
    expect(listFilesRequest("org", { ...ROOT, folderId: "all" }, { pageSize: 50 })).toMatchObject({
      folderId: "all",
      viewScope: FileViewScope.ALL,
      sortField: FileSortField.UPDATED_AT,
    });
  });

  it("maps saved filter criteria onto the proto filter", () => {
    const filter = filterCriteriaToProto({
      extensions: ["PDF"],
      mimeCategories: ["image", "document"],
      ownerIds: ["u1"],
      tagIds: ["t1"],
      sizeMinBytes: 0,
      sizeMaxBytes: 2048,
      createdAfter: "2026-01-01T00:00:00.000Z",
    });
    expect(filter).toMatchObject({
      extensions: ["pdf"],
      mimeCategories: ["document", "image"],
      ownerIds: ["u1"],
      tagIds: ["t1"],
      sizeMinBytes: 0n,
      sizeMaxBytes: 2048n,
      createdBefore: undefined,
    });
    expect(
      timestampDate(filter.createdAfter as Parameters<typeof timestampDate>[0]).toISOString(),
    ).toBe("2026-01-01T00:00:00.000Z");
  });
});

describe("listIsFresh", () => {
  const now = 1_000_000_000;

  it("keeps a recently used list and refetches one idle past the limit", () => {
    expect(listIsFresh(list(ROOT, { lastAccessed: now - FILE_LIST_IDLE_MS }), now)).toBe(true);
    expect(listIsFresh(list(ROOT, { lastAccessed: now - FILE_LIST_IDLE_MS - 1 }), now)).toBe(false);
  });

  it("refetches a missing, invalidated or failed list but not one in flight", () => {
    expect(listIsFresh(undefined, now)).toBe(false);
    expect(listIsFresh(list(ROOT, { lastAccessed: now, invalidated: true }), now)).toBe(false);
    expect(listIsFresh(list(ROOT, { lastAccessed: now, status: "failed" }), now)).toBe(false);
    expect(listIsFresh(list(ROOT, { status: "loading" }), now)).toBe(true);
  });
});

describe("restoredScrollIndex", () => {
  const now = 1_000_000_000;
  const ids = Array.from({ length: 300 }, (_, i) => `f${i}`);

  it("reopens a fresh list at the row it was left on, within the loaded rows", () => {
    expect(restoredScrollIndex(list(ROOT, { ids, lastAccessed: now, scrollIndex: 250 }), now)).toBe(
      250,
    );
    expect(
      restoredScrollIndex(
        list(ROOT, { ids: ids.slice(0, 100), lastAccessed: now, scrollIndex: 250 }),
        now,
      ),
    ).toBe(99);
  });

  it("opens at the top when a new first page is about to replace the rows", () => {
    const left = { ids, scrollIndex: 250 };
    expect(restoredScrollIndex(undefined, now)).toBe(0);
    expect(
      restoredScrollIndex(list(ROOT, { ...left, lastAccessed: now - FILE_LIST_IDLE_MS - 1 }), now),
    ).toBe(0);
    expect(
      restoredScrollIndex(list(ROOT, { ...left, lastAccessed: now, invalidated: true }), now),
    ).toBe(0);
    expect(
      restoredScrollIndex(list(ROOT, { ...left, lastAccessed: now, status: "loading" }), now),
    ).toBe(0);
  });
});

describe("placementInList", () => {
  it("puts a new file at the head of a newest-first list in its folder", () => {
    expect(placementInList(list(ROOT), file("a"), "me", true)).toBe("head");
    expect(placementInList(list({ ...ROOT, folderId: "all" }), file("a"), "me", true)).toBe("head");
  });

  it("leaves lists of another folder or scope alone", () => {
    expect(placementInList(list(ROOT), file("a", { folderId: "f1" }), "me", true)).toBe("none");
    expect(placementInList(list({ ...ROOT, viewScope: "shared" }), file("a"), "me", true)).toBe(
      "none",
    );
    const orgFile = file("a", { accessMode: AccessMode.OPEN_TO_ORG });
    expect(placementInList(list({ ...ROOT, viewScope: "organization" }), orgFile, "me", true)).toBe(
      "head",
    );
  });

  it("appends to a fully loaded ascending list and waits for the last page otherwise", () => {
    const ascending = { ...ROOT, sortOrder: "asc" as const };
    expect(placementInList(list(ascending), file("a"), "me", true)).toBe("tail");
    expect(placementInList(list(ascending, { nextCursor: "c" }), file("a"), "me", true)).toBe(
      "none",
    );
  });

  it("asks for a refetch when only the server can tell the place", () => {
    expect(placementInList(list({ ...ROOT, sortBy: "filename" }), file("a"), "me", true)).toBe(
      "refetch",
    );
    expect(
      placementInList(list({ ...ROOT, filter: { extensions: ["txt"] } }), file("a"), "me", true),
    ).toBe("refetch");
    expect(placementInList(list(ROOT), file("a"), "me", false)).toBe("refetch");
    expect(placementInList(list({ ...ROOT, viewScope: "personal" }), file("a"), null, true)).toBe(
      "refetch",
    );
  });

  it("does nothing for a file the list already holds", () => {
    expect(placementInList(list(ROOT, { ids: ["a"] }), file("a"), "me", true)).toBe("none");
  });
});

describe("evictFiles", () => {
  function cache(overrides: Partial<FileCacheState> = {}): FileCacheState {
    return {
      filesById: {},
      lists: {},
      activeListKey: null,
      currentFileId: null,
      selectedFileIds: [],
      lastTouched: {},
      touchClock: 0,
      ...overrides,
    };
  }

  function cached(...ids: string[]) {
    const filesById: Record<string, SerializedFile> = {};
    const lastTouched: Record<string, number> = {};
    ids.forEach((id, index) => {
      filesById[id] = file(id);
      lastTouched[id] = index + 1;
    });
    return { filesById, lastTouched, touchClock: ids.length };
  }

  it("drops rows no list references, oldest first", () => {
    const state = cache({
      ...cached("old", "mid", "listed", "new"),
      lists: { other: list(ROOT, { ids: ["listed"], lastAccessed: 5 }) },
    });

    evictFiles(state, 2);

    expect(Object.keys(state.filesById).sort()).toEqual(["listed", "new"]);
    expect(state.lastTouched).not.toHaveProperty("old");
  });

  it("never evicts the active list, the open file or the selection", () => {
    const active = fileListKey(ROOT);
    const state = cache({
      ...cached("a", "b", "open", "picked", "loose"),
      lists: { [active]: list(ROOT, { ids: ["a", "b"] }) },
      activeListKey: active,
      currentFileId: "open",
      selectedFileIds: ["picked"],
    });

    evictFiles(state, 1);

    expect(Object.keys(state.filesById).sort()).toEqual(["a", "b", "open", "picked"]);
    expect(state.lists[active].ids).toEqual(["a", "b"]);
  });

  it("evicts the least recently used other list with its ids when loose rows are not enough", () => {
    const active = fileListKey(ROOT);
    const stale = fileListKey({ ...ROOT, folderId: "f-stale" });
    const recent = fileListKey({ ...ROOT, folderId: "f-recent" });
    const state = cache({
      ...cached("a", "s1", "s2", "r1"),
      lists: {
        [active]: list(ROOT, { ids: ["a"], lastAccessed: 1 }),
        [stale]: list({ ...ROOT, folderId: "f-stale" }, { ids: ["s1", "s2"], lastAccessed: 10 }),
        [recent]: list({ ...ROOT, folderId: "f-recent" }, { ids: ["r1"], lastAccessed: 20 }),
      },
      activeListKey: active,
    });

    evictFiles(state, 2);

    expect(Object.keys(state.lists).sort()).toEqual([active, recent].sort());
    expect(Object.keys(state.filesById).sort()).toEqual(["a", "r1"]);
  });

  it("never evicts a list with a request in flight or a list being written", () => {
    const inFlight = fileListKey({ ...ROOT, folderId: "f-flight" });
    const written = fileListKey({ ...ROOT, folderId: "f-written" });
    const idle = fileListKey({ ...ROOT, folderId: "f-idle" });
    const state = cache({
      ...cached("x1", "w1", "i1"),
      lists: {
        [inFlight]: list(
          { ...ROOT, folderId: "f-flight" },
          { ids: ["x1"], lastAccessed: 0, status: "loadingMore", requestId: "req" },
        ),
        [written]: list({ ...ROOT, folderId: "f-written" }, { ids: ["w1"], lastAccessed: 1 }),
        [idle]: list({ ...ROOT, folderId: "f-idle" }, { ids: ["i1"], lastAccessed: 2 }),
      },
    });

    evictFiles(state, 1, [written]);

    expect(Object.keys(state.lists).sort()).toEqual([inFlight, written].sort());
    expect(Object.keys(state.filesById).sort()).toEqual(["w1", "x1"]);
  });
});

describe("listRequestRefused", () => {
  it("tells a refused request from a failure a retry can fix", () => {
    const refused = list(ROOT, {
      status: "failed",
      error: "[invalid_argument] filter.tag_ids: At most 20 distinct values",
    });
    expect(listRequestRefused(refused)).toBe(true);
    expect(
      listRequestRefused(list(ROOT, { status: "failed", error: "[unavailable] offline" })),
    ).toBe(false);
    expect(listRequestRefused(list(ROOT))).toBe(false);
    expect(listRequestRefused(undefined)).toBe(false);
  });
});

describe("filterCriteriaLimitError", () => {
  const ids = (count: number) => Array.from({ length: count }, (_, index) => `v${index}`);

  it("accepts a filter at the server's limits", () => {
    expect(
      filterCriteriaLimitError({
        tagIds: ids(MAX_FILTER_TAGS),
        extensions: ids(MAX_FILTER_VALUES),
      }),
    ).toBeNull();
  });

  it("refuses more tags or values than the server lists", () => {
    expect(filterCriteriaLimitError({ tagIds: ids(MAX_FILTER_TAGS + 1) })).toMatch(/tags/);
    expect(filterCriteriaLimitError({ ownerIds: ids(MAX_FILTER_VALUES + 1) })).toMatch(/owners/);
  });

  it("counts distinct values the way the server does", () => {
    const repeated = [...ids(MAX_FILTER_TAGS), ...ids(MAX_FILTER_TAGS)];
    expect(filterCriteriaLimitError({ tagIds: repeated })).toBeNull();
  });
});

describe("list invalidation after an edit", () => {
  function stateWith(lists: Record<string, FileList>): FileCacheState {
    return {
      filesById: {},
      lists,
      activeListKey: null,
      currentFileId: null,
      selectedFileIds: [],
      lastTouched: {},
      touchClock: 0,
    };
  }

  const at = (seconds: number) => ({ seconds, nanos: 0 });

  it("marks a list stale when the value it sorts on changed", () => {
    const byName: FileListParams = { ...ROOT, sortBy: "filename", sortOrder: "asc" };
    const bySize: FileListParams = { ...ROOT, sortBy: "size_bytes" };
    const state = stateWith({
      name: list(byName, { ids: ["a"] }),
      size: list(bySize, { ids: ["a"] }),
    });

    invalidateListsForEdit(state, file("a"), file("a", { filename: "zeta.txt" }));

    expect(state.lists.name.invalidated).toBe(true);
    expect(state.lists.size.invalidated).toBe(false);
  });

  it("marks a recent list stale for a file it has not loaded once its update time moves", () => {
    const recent: FileListParams = { ...ROOT, folderId: "all" };
    const state = stateWith({ recent: list(recent, { ids: ["other"] }) });

    invalidateListsForEdit(
      state,
      file("a", { updatedAt: at(10) }),
      file("a", { updatedAt: at(20), version: 2 }),
    );

    expect(state.lists.recent.invalidated).toBe(true);
  });

  it("marks a filtered list stale when a field the filter reads changed", () => {
    const tagged: FileListParams = { ...ROOT, filter: { tagIds: ["invoice"] } };
    const plain: FileListParams = { ...ROOT, sortBy: "filename" };
    const state = stateWith({
      tagged: list(tagged, { ids: ["a"] }),
      plain: list(plain, { ids: ["a"] }),
    });

    invalidateListsForEdit(state, file("a", { tagIds: ["invoice"] }), file("a", { tagIds: [] }));

    expect(state.lists.tagged.invalidated).toBe(true);
    expect(state.lists.plain.invalidated).toBe(false);
  });

  it("leaves lists of other folders that do not hold the row alone", () => {
    const other: FileListParams = { ...ROOT, folderId: "f-other", sortBy: "filename" };
    const state = stateWith({ other: list(other, { ids: ["b"] }) });

    invalidateListsForEdit(state, undefined, file("a", { filename: "renamed.txt" }));

    expect(state.lists.other.invalidated).toBe(false);
  });

  it("marks every list over a trashed folder subtree stale, and lists across every folder", () => {
    const state = stateWith({
      parent: list(ROOT),
      deleted: list({ ...ROOT, folderId: "f1" }),
      nested: list({ ...ROOT, folderId: "f2" }),
      all: list({ ...ROOT, folderId: "all" }),
      sibling: list({ ...ROOT, folderId: "f3" }),
    });

    invalidateFolderLists(state, ["f1", "f2"]);

    expect(
      Object.entries(state.lists)
        .filter(([, entry]) => entry.invalidated)
        .map(([key]) => key)
        .sort(),
    ).toEqual(["all", "deleted", "nested"]);
  });
});
