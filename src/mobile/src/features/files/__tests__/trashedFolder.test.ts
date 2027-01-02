import { create } from "@bufbuild/protobuf";
import {
  GetFilesTreeResponseSchema,
  ListFilesResponseSchema,
  ListTrashResponseSchema,
} from "@uniffy/proto/files/v1/files_pb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { filesApi } from "@shared/files/filesApi";
import {
  deleteFolderQuestion,
  keptFilesIn,
  MAX_FOLDERS_CHECKED,
} from "@features/files/trashedFolder";

vi.mock("@shared/files/filesApi", () => ({
  filesApi: { listTrash: vi.fn(), listFiles: vi.fn(), getFilesTree: vi.fn() },
}));

type Place = { files?: number; folders?: Record<string, number>; trashed?: string[] };

/** Live files, live subfolders with their number of files, and trashed subfolders of each folder. */
function serve(places: Record<string, Place>) {
  vi.mocked(filesApi.listFiles).mockImplementation(async ({ folderIds }) =>
    create(ListFilesResponseSchema, {
      totalCount: (folderIds ?? []).reduce((sum, id) => sum + (places[id]?.files ?? 0), 0),
    }),
  );
  vi.mocked(filesApi.getFilesTree).mockImplementation(async ({ rootFolderId }) =>
    create(GetFilesTreeResponseSchema, {
      nodes: Object.entries(places[rootFolderId!]?.folders ?? {}).map(([id, childCount]) => ({
        id,
        isFolder: true,
        childCount: childCount + 1,
        children: [{ id: `${id}-empty`, isFolder: true }],
      })),
    }),
  );
  vi.mocked(filesApi.listTrash).mockImplementation(async ({ folderId }) =>
    create(ListTrashResponseSchema, {
      folders: (places[folderId!]?.trashed ?? []).map((id) => ({ id })),
    }),
  );
}

beforeEach(() => vi.clearAllMocks());

describe("keptFilesIn", () => {
  it("finds nothing in a folder that was deleted with its content", async () => {
    serve({ top: { trashed: ["sub"] } });
    expect(await keptFilesIn("org", "top")).toEqual({ count: 0, more: false });
  });

  it("counts live files directly inside, in live folders and below trashed ones", async () => {
    serve({
      top: { files: 2, folders: { live: 3 }, trashed: ["sub"] },
      sub: { files: 1, trashed: ["deep"] },
      deep: { folders: { alsoLive: 4 } },
    });
    expect(await keptFilesIn("org", "top")).toEqual({ count: 10, more: false });
  });

  it("stops at a limit and says that there can be more", async () => {
    const many = Array.from({ length: MAX_FOLDERS_CHECKED + 5 }, (_, i) => `f${i}`);
    serve({ top: { files: 1, trashed: many } });
    expect(await keptFilesIn("org", "top")).toEqual({ count: 1, more: true });
    expect(filesApi.getFilesTree).toHaveBeenCalledTimes(MAX_FOLDERS_CHECKED);
  });

  it("fails when a folder cannot be checked", async () => {
    serve({ top: {} });
    vi.mocked(filesApi.listFiles).mockRejectedValue(new Error("offline"));
    await expect(keptFilesIn("org", "top")).rejects.toThrow("offline");
  });
});

describe("deleteFolderQuestion", () => {
  it("names the content of a folder", () => {
    expect(deleteFolderQuestion("Plans", { count: 0, more: false })).toBe(
      '"Plans" and everything in it will be deleted forever. This cannot be undone.',
    );
  });

  it("names the number of files nobody deleted", () => {
    expect(deleteFolderQuestion("Plans", { count: 1, more: false })).toContain("1 file that was");
    expect(deleteFolderQuestion("Plans", { count: 2, more: false })).toContain("2 files that were");
    expect(deleteFolderQuestion("Plans", { count: 1, more: true })).toContain("1 or more files");
  });
});
