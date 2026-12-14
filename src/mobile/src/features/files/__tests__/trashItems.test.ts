import { create } from "@bufbuild/protobuf";
import { InfiniteQueryObserver, QueryClient } from "@tanstack/react-query";
import { ListTrashResponseSchema } from "@uniffy/proto/files/v1/files_pb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { filesApi } from "@features/files/filesApi";
import {
  TRASH_PAGE_SIZE,
  trashItemRows,
  trashItemsOptions,
  trashRowKey,
  type TrashPage,
} from "@features/files/trashItems";

vi.mock("@features/files/filesApi", () => ({
  filesApi: { listTrash: vi.fn() },
}));

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

function page(folders: string[], files: string[], nextCursor?: string) {
  return create(ListTrashResponseSchema, {
    folders: folders.map((name) => ({ id: `folder-${name}`, name })),
    files: files.map((name) => ({
      id: `file-${name}`,
      filename: name,
      mimeType: "application/pdf",
      sizeBytes: 2048n,
    })),
    folderSummaries: Object.fromEntries(
      folders.map((name) => [`folder-${name}`, { itemCount: 3, sizeBytes: 4096n }]),
    ),
    nextCursor,
  });
}

function requestAt(call: number) {
  return vi.mocked(filesApi.listTrash).mock.calls[call][0];
}

function names(data: { pages: readonly TrashPage[] } | undefined) {
  return trashItemRows(data).map((row) =>
    row.kind === "folder" ? `${row.folder.name}/` : row.file.name,
  );
}

afterEach(() => {
  client.clear();
  vi.resetAllMocks();
});

describe("trash paging", () => {
  it("requests the next page with next_cursor and stops once it is unset", async () => {
    vi.mocked(filesApi.listTrash)
      .mockResolvedValueOnce(page(["Old"], ["a.pdf"], "cursor-2"))
      .mockResolvedValueOnce(page([], ["b.pdf"]));
    const observer = new InfiniteQueryObserver(client, trashItemsOptions("org"));
    const unsubscribe = observer.subscribe(() => {});

    await vi.waitFor(() => expect(observer.getCurrentResult().isSuccess).toBe(true));
    expect(observer.getCurrentResult().hasNextPage).toBe(true);
    const first = requestAt(0);
    expect(first.organizationId).toBe("org");
    expect(first.pageSize).toBe(TRASH_PAGE_SIZE);
    expect(first.cursor).toBeUndefined();
    expect(first.folderId).toBeUndefined();

    const second = await observer.fetchNextPage();
    expect(requestAt(1).cursor).toBe("cursor-2");
    expect(second.hasNextPage).toBe(false);
    expect(names(second.data)).toEqual(["Old/", "a.pdf", "b.pdf"]);
    unsubscribe();
  });

  it("treats an empty next_cursor as the last page", async () => {
    vi.mocked(filesApi.listTrash).mockResolvedValueOnce(page([], ["a.pdf"], ""));
    const observer = new InfiniteQueryObserver(client, trashItemsOptions("org"));
    const unsubscribe = observer.subscribe(() => {});

    await vi.waitFor(() => expect(observer.getCurrentResult().isSuccess).toBe(true));
    expect(observer.getCurrentResult().hasNextPage).toBe(false);
    unsubscribe();
  });

  it("carries each folder's trashed contents from the summaries", async () => {
    vi.mocked(filesApi.listTrash).mockResolvedValueOnce(page(["Old"], []));
    const data = await client.fetchInfiniteQuery(trashItemsOptions("org"));

    expect(data.pages[0].folders).toEqual([
      { id: "folder-Old", name: "Old", itemCount: 3, size: "4.0 KB" },
    ]);
  });

  it("waits for an organization", () => {
    expect(trashItemsOptions(null).enabled).toBe(false);
    expect(trashItemsOptions("org").enabled).toBe(true);
  });

  it("is refreshed by the trash mutations' invalidation", async () => {
    vi.mocked(filesApi.listTrash).mockResolvedValueOnce(page([], ["a.pdf"]));
    const options = trashItemsOptions("org");
    await client.fetchInfiniteQuery(options);

    await client.invalidateQueries({ queryKey: ["files-trash"] });
    expect(client.getQueryState(options.queryKey)?.isInvalidated).toBe(true);
  });
});

describe("trash rows", () => {
  it("keeps the first occurrence of a row seen on two pages", () => {
    const folder = { id: "f1", name: "Old", itemCount: 0, size: "0 B" };
    const file = { id: "x", name: "a.pdf", ext: "pdf", mimeType: "", size: "1 KB" };
    const rows = trashItemRows({
      pages: [
        { folders: [folder], files: [file], nextCursor: "c" },
        { folders: [], files: [file, { ...file, id: "f1", name: "same-id.pdf" }] },
      ],
    });

    expect(rows.map(trashRowKey)).toEqual(["folder:f1", "file:x", "file:f1"]);
  });

  it("is empty before the first page loads", () => {
    expect(trashItemRows(undefined)).toEqual([]);
  });
});
