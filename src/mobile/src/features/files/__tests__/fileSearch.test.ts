import { create } from "@bufbuild/protobuf";
import { InfiniteQueryObserver, QueryClient } from "@tanstack/react-query";
import { SearchResponseSchema, SearchResultType } from "@uniffy/proto/search/v1/search_pb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { searchApi } from "@features/search/searchApi";
import {
  FILE_SEARCH_PAGE_SIZE,
  fileSearchOptions,
  type FileSearchParams,
} from "@features/files/fileSearch";
import { folderFileRows } from "@features/files/folderFiles";

vi.mock("@features/search/searchApi", () => ({
  searchApi: { search: vi.fn() },
}));
vi.mock("@features/files/filesApi", () => ({ filesApi: {} }));

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

const IN_FOLDER: FileSearchParams = {
  organizationId: "org",
  folderId: "folder",
  scope: "all",
  term: "report",
};

function hits(names: string[], nextOffset?: number) {
  return create(SearchResponseSchema, {
    items: names.map((name) => ({
      urn: `urn:uniffy:content:FILE:id-${name}`,
      title: name,
      type: SearchResultType.FILE,
      metadata: { mime_type: "application/pdf", file_size: "2048", file_version: "3" },
    })),
    hasMore: nextOffset !== undefined,
    nextOffset: nextOffset ?? 0,
  });
}

function requestAt(call: number) {
  return vi.mocked(searchApi.search).mock.calls[call][0];
}

afterEach(() => {
  client.clear();
  vi.resetAllMocks();
});

describe("folder file search", () => {
  it("searches file names inside the open folder", async () => {
    vi.mocked(searchApi.search).mockResolvedValueOnce(hits([]));
    await client.fetchInfiniteQuery(fileSearchOptions(IN_FOLDER));

    const request = requestAt(0);
    expect(request.organizationId).toBe("org");
    expect(request.query).toBe("report");
    expect(request.typeFilters).toEqual([SearchResultType.FILE]);
    expect(request.metadataFilters).toEqual({ folder_id: "folder" });
    expect(request.nameMatchesOnly).toBe(true);
    expect(request.myContentOnly).toBe(false);
    expect(request.limit).toBe(FILE_SEARCH_PAGE_SIZE);
    expect(request.offset).toBe(0);
  });

  it("searches every folder from the root and narrows my files to the caller", async () => {
    vi.mocked(searchApi.search).mockResolvedValueOnce(hits([]));
    await client.fetchInfiniteQuery(
      fileSearchOptions({ ...IN_FOLDER, folderId: null, scope: "personal" }),
    );

    const request = requestAt(0);
    expect(request.metadataFilters).toEqual({});
    expect(request.myContentOnly).toBe(true);
  });

  it("pages by next_offset and stops when the server has no more", async () => {
    vi.mocked(searchApi.search)
      .mockResolvedValueOnce(hits(["a.pdf", "b.pdf"], 2))
      .mockResolvedValueOnce(hits(["c.pdf"]));
    const observer = new InfiniteQueryObserver(client, fileSearchOptions(IN_FOLDER));
    const unsubscribe = observer.subscribe(() => {});

    await vi.waitFor(() => expect(observer.getCurrentResult().isSuccess).toBe(true));
    expect(observer.getCurrentResult().hasNextPage).toBe(true);

    const second = await observer.fetchNextPage();
    expect(requestAt(1).offset).toBe(2);
    expect(second.hasNextPage).toBe(false);
    expect(folderFileRows(second.data, "").map((file) => file.name)).toEqual([
      "a.pdf",
      "b.pdf",
      "c.pdf",
    ]);
    unsubscribe();
  });

  it("turns a hit into a list row with its size and version", async () => {
    vi.mocked(searchApi.search).mockResolvedValueOnce(hits(["q3 report.pdf"]));
    const data = await client.fetchInfiniteQuery(fileSearchOptions(IN_FOLDER));

    expect(folderFileRows(data, "")).toEqual([
      {
        id: "id-q3 report.pdf",
        name: "q3 report.pdf",
        ext: "pdf",
        mimeType: "application/pdf",
        size: "2.0 KB",
        version: 3,
      },
    ]);
  });

  it("stays idle without a term or an organization", () => {
    expect(fileSearchOptions({ ...IN_FOLDER, term: "" }).enabled).toBe(false);
    expect(fileSearchOptions({ ...IN_FOLDER, organizationId: null }).enabled).toBe(false);
    expect(fileSearchOptions(IN_FOLDER).enabled).toBe(true);
  });

  it("is invalidated with the other file lists", () => {
    expect(fileSearchOptions(IN_FOLDER).queryKey[0]).toBe("files");
  });
});
