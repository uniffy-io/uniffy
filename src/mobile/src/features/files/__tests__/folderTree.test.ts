import { create } from "@bufbuild/protobuf";
import { GetFilesTreeResponseSchema } from "@uniffy/proto/files/v1/files_pb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { filesApi } from "@shared/files/filesApi";
import type { FolderNode } from "@features/files/fileSerializer";
import { allFolders } from "@features/files/folderTree";
import { useFolderTree } from "@features/files/useFiles";

vi.mock("@shared/files/filesApi", () => ({
  filesApi: { getFilesTree: vi.fn() },
}));
vi.mock("@features/search/searchApi", () => ({ searchApi: {} }));
vi.mock("@core/providers/AuthContext", () => ({
  useAuth: () => ({ organizationId: "org", user: { id: "me" } }),
}));
// The hook hands back its query options unrun, so a test can call the query function itself.
vi.mock("@tanstack/react-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-query")>()),
  useQuery: (options: unknown) => options,
}));

interface TreeQuery {
  queryKey: unknown[];
  queryFn: (context: { signal: AbortSignal }) => Promise<FolderNode[]>;
}

/** A component called as a plain function; the hooks it reaches are the stubs above. */
function TreeProbe(personalOnly?: boolean): TreeQuery {
  return useFolderTree(personalOnly) as unknown as TreeQuery;
}

afterEach(() => {
  vi.resetAllMocks();
});

describe("folder tree", () => {
  it("asks for folders only and keeps the server's child counts", async () => {
    vi.mocked(filesApi.getFilesTree).mockResolvedValueOnce(
      create(GetFilesTreeResponseSchema, {
        nodes: [
          {
            id: "docs",
            name: "Docs",
            isFolder: true,
            childCount: 120,
            children: [
              { id: "drafts", name: "Drafts", isFolder: true, childCount: 4 },
              { id: "a", name: "a.pdf", isFolder: false },
            ],
          },
          { id: "loose", name: "loose.txt", isFolder: false },
        ],
      }),
    );
    const signal = new AbortController().signal;

    const folders = await TreeProbe().queryFn({ signal });

    const [request, options] = vi.mocked(filesApi.getFilesTree).mock.calls[0];
    expect(request).toEqual({ organizationId: "org", personalOnly: false });
    expect(options).toEqual({ signal });
    expect(folders).toEqual([
      {
        id: "docs",
        name: "Docs",
        childCount: 120,
        children: [{ id: "drafts", name: "Drafts", childCount: 4, children: [] }],
      },
    ]);
  });

  it("keeps the personal tree apart from the full one", async () => {
    vi.mocked(filesApi.getFilesTree).mockResolvedValueOnce(create(GetFilesTreeResponseSchema));

    const personal = TreeProbe(true);
    await personal.queryFn({ signal: new AbortController().signal });

    expect(personal.queryKey).not.toEqual(TreeProbe(false).queryKey);
    expect(vi.mocked(filesApi.getFilesTree).mock.calls[0][0]).toEqual({
      organizationId: "org",
      personalOnly: true,
    });
  });
});

describe("allFolders", () => {
  it("finds folders at any depth", () => {
    const folder = (name: string, children: FolderNode[] = []): FolderNode => ({
      id: name,
      name,
      children,
      childCount: children.length,
    });
    const tree = [
      folder("Docs", [folder("Drafts", [folder("Old")]), folder("Plans")]),
      folder("X"),
    ];
    expect(allFolders(tree).map(({ name }) => name)).toEqual([
      "Docs",
      "Drafts",
      "Old",
      "Plans",
      "X",
    ]);
  });
});
