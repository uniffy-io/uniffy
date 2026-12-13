import { create } from "@bufbuild/protobuf";
import { InfiniteQueryObserver, QueryClient } from "@tanstack/react-query";
import {
  FileSortField,
  FileViewScope,
  ListFilesResponseSchema,
} from "@uniffy/proto/files/v1/files_pb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { filesApi } from "@features/files/filesApi";
import {
  firstPageOnly,
  FOCUS_REFETCH_MAX_PAGES,
  FOLDER_FILES_PAGE_SIZE,
  folderFileRows,
  folderFilesOptions,
  type FolderFilesParams,
} from "@features/files/folderFiles";

vi.mock("@features/files/filesApi", () => ({
  filesApi: { listFiles: vi.fn() },
}));

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

const ROOT: FolderFilesParams = {
  organizationId: "org",
  userId: "me",
  folderId: null,
  scope: "all",
  sortKey: "name",
  sortDir: "asc",
};

function page(names: string[], nextCursor?: string) {
  return create(ListFilesResponseSchema, {
    files: names.map((name) => ({
      id: `id-${name}`,
      filename: name,
      mimeType: "application/pdf",
      sizeBytes: 2048n,
    })),
    nextCursor,
  });
}

function requestAt(call: number) {
  return vi.mocked(filesApi.listFiles).mock.calls[call][0];
}

afterEach(() => {
  client.clear();
  vi.resetAllMocks();
});

describe("folder file paging", () => {
  it("requests the next page with next_cursor and stops once it is unset", async () => {
    vi.mocked(filesApi.listFiles)
      .mockResolvedValueOnce(page(["a.pdf", "b.pdf"], "cursor-2"))
      .mockResolvedValueOnce(page(["c.pdf"]));
    const observer = new InfiniteQueryObserver(client, folderFilesOptions(ROOT));
    const unsubscribe = observer.subscribe(() => {});

    await vi.waitFor(() => expect(observer.getCurrentResult().isSuccess).toBe(true));
    expect(observer.getCurrentResult().hasNextPage).toBe(true);
    expect(requestAt(0).cursor).toBeUndefined();

    const second = await observer.fetchNextPage();
    expect(requestAt(1).cursor).toBe("cursor-2");
    expect(second.hasNextPage).toBe(false);

    await observer.fetchNextPage();
    expect(filesApi.listFiles).toHaveBeenCalledTimes(2);
    expect(folderFileRows(second.data, "").map((file) => file.name)).toEqual([
      "a.pdf",
      "b.pdf",
      "c.pdf",
    ]);
    unsubscribe();
  });

  it("treats an empty next_cursor as the last page", async () => {
    vi.mocked(filesApi.listFiles).mockResolvedValueOnce(page(["a.pdf"], ""));
    const observer = new InfiniteQueryObserver(client, folderFilesOptions(ROOT));
    const unsubscribe = observer.subscribe(() => {});

    await vi.waitFor(() => expect(observer.getCurrentResult().isSuccess).toBe(true));
    expect(observer.getCurrentResult().hasNextPage).toBe(false);
    unsubscribe();
  });

  it("lists the root with folder_id unset in the all view", async () => {
    vi.mocked(filesApi.listFiles).mockResolvedValueOnce(page([]));
    await client.fetchInfiniteQuery(folderFilesOptions(ROOT));

    const request = requestAt(0);
    expect(request.organizationId).toBe("org");
    expect(request.folderId).toBeUndefined();
    expect(request.viewScope).toBe(FileViewScope.ALL);
    expect(request.filter).toBeUndefined();
    expect(request.sortField).toBe(FileSortField.FILENAME);
    expect(request.sortOrder).toBe("asc");
    expect(request.pageSize).toBe(FOLDER_FILES_PAGE_SIZE);
  });

  it("narrows my files to the caller as owner inside the open folder", async () => {
    vi.mocked(filesApi.listFiles).mockResolvedValueOnce(page([]));
    await client.fetchInfiniteQuery(
      folderFilesOptions({
        ...ROOT,
        folderId: "folder",
        scope: "personal",
        sortKey: "size",
        sortDir: "desc",
      }),
    );

    const request = requestAt(0);
    expect(request.folderId).toBe("folder");
    expect(request.viewScope).toBe(FileViewScope.ALL);
    expect(request.filter?.ownerIds).toEqual(["me"]);
    expect(request.sortField).toBe(FileSortField.SIZE);
    expect(request.sortOrder).toBe("desc");
  });

  it("waits for the signed in user before listing my files", () => {
    expect(folderFilesOptions({ ...ROOT, scope: "personal", userId: null }).enabled).toBe(false);
    expect(folderFilesOptions({ ...ROOT, organizationId: null }).enabled).toBe(false);
    expect(folderFilesOptions(ROOT).enabled).toBe(true);
  });

  it("keeps one cached list per folder, scope and sort", () => {
    const keys = [
      folderFilesOptions(ROOT).queryKey,
      folderFilesOptions({ ...ROOT, folderId: "folder" }).queryKey,
      folderFilesOptions({ ...ROOT, scope: "personal" }).queryKey,
      folderFilesOptions({ ...ROOT, sortDir: "desc" }).queryKey,
      folderFilesOptions({ ...ROOT, sortKey: "size" }).queryKey,
    ].map((key) => JSON.stringify(key));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("refetches on a return to the app only while few pages are loaded", () => {
    const refetchOnFocus = folderFilesOptions(ROOT).refetchOnWindowFocus as unknown as (query: {
      state: { data?: { pages: unknown[] } };
    }) => boolean;
    const withPages = (count: number) => ({
      state: { data: { pages: Array.from({ length: count }, () => ({ files: [] })) } },
    });

    expect(refetchOnFocus({ state: {} })).toBe(true);
    expect(refetchOnFocus(withPages(FOCUS_REFETCH_MAX_PAGES))).toBe(true);
    expect(refetchOnFocus(withPages(FOCUS_REFETCH_MAX_PAGES + 1))).toBe(false);
  });

  it("refetches one page after the cache is cut back to its first page", async () => {
    vi.mocked(filesApi.listFiles)
      .mockResolvedValueOnce(page(["a.pdf"], "cursor-2"))
      .mockResolvedValueOnce(page(["b.pdf"], "cursor-3"))
      .mockResolvedValueOnce(page(["a.pdf", "new.pdf"], "cursor-2"));
    const options = folderFilesOptions(ROOT);
    const observer = new InfiniteQueryObserver(client, options);
    const unsubscribe = observer.subscribe(() => {});
    await vi.waitFor(() => expect(observer.getCurrentResult().isSuccess).toBe(true));
    await observer.fetchNextPage();

    client.setQueryData(options.queryKey, firstPageOnly);
    const refreshed = await observer.refetch();

    expect(filesApi.listFiles).toHaveBeenCalledTimes(3);
    expect(requestAt(2).cursor).toBeUndefined();
    expect(folderFileRows(refreshed.data, "").map((file) => file.name)).toEqual([
      "a.pdf",
      "new.pdf",
    ]);
    expect(observer.getCurrentResult().hasNextPage).toBe(true);
    unsubscribe();
  });

  it("is refreshed by the file mutations' invalidation", async () => {
    vi.mocked(filesApi.listFiles).mockResolvedValueOnce(page(["a.pdf"]));
    const options = folderFilesOptions(ROOT);
    await client.fetchInfiniteQuery(options);

    await client.invalidateQueries({ queryKey: ["files"] });
    expect(client.getQueryState(options.queryKey)?.isInvalidated).toBe(true);
  });
});

describe("folder file rows", () => {
  const data = {
    pages: [
      { files: [row("a", "Report.pdf"), row("b", "notes.txt")], nextCursor: "c" },
      { files: [row("c", "report-final.pdf"), row("a", "Report.pdf")] },
    ],
    pageParams: [undefined, "c"],
  };

  function row(id: string, name: string) {
    return { id, name, ext: "", mimeType: "", size: "1 KB" };
  }

  it("renders every loaded page in server order, each file once", () => {
    expect(folderFileRows(data, "").map((file) => file.id)).toEqual(["a", "b", "c"]);
  });

  it("matches the lowercased search query against loaded names", () => {
    expect(folderFileRows(data, "report").map((file) => file.id)).toEqual(["a", "c"]);
  });

  it("is empty before the first page arrives", () => {
    expect(folderFileRows(undefined, "")).toEqual([]);
  });

  it("cuts a loaded list back to its first page and its first cursor", () => {
    expect(firstPageOnly(data)).toEqual({ pages: [data.pages[0]], pageParams: [undefined] });
    expect(firstPageOnly(undefined)).toBeUndefined();
  });
});
