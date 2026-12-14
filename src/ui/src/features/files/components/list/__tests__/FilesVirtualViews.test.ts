import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { create } from "@bufbuild/protobuf";
import { FileSchema, ListFilesResponseSchema } from "@uniffy/proto/files/v1/files_pb";
import { AccessMode, ContentRole } from "@uniffy/proto/common/v1/common_pb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FilesListView } from "@/features/files/components/list/FilesListView";
import { FilesGridView } from "@/features/files/components/list/FilesGridView";
import { LIST_ROW_HEIGHT } from "@/features/files/components/list/constants";
import type { FilesItemsContext } from "@/features/files/components/list/FilesViewItems";
import {
  fetchFilesPage,
  filesReducer,
  setActiveFileList,
  setFileListScrollIndex,
} from "@/features/files/store/filesSlice";
import {
  FILE_LIST_IDLE_MS,
  fileListKey,
  type FileListParams,
} from "@/features/files/store/fileLists";
import type { SerializedFile } from "@/features/files/store/filesThunks";
import type { SerializedTreeNode } from "@/features/files/store/filesTreeThunks";
import { gridColumns, type GridRow, type ListItem } from "@/features/files/utils/filesViewRows";

type ScrollerProps = Record<string, unknown> & {
  data?: Array<ListItem | GridRow>;
  context?: unknown;
  components?: {
    Header?: ComponentType<{ context: unknown }>;
    Footer?: ComponentType<{ context: unknown }>;
  };
  itemContent: (index: number, item: ListItem | GridRow, context: unknown) => unknown;
  computeItemKey: (index: number, item: ListItem | GridRow, context: unknown) => string;
  initialTopMostItemIndex?: number;
  fixedItemHeight?: number;
  endReached?: (index: number) => void;
};

// jsdom is not in this workspace and the suite renders on the server, where react-virtuoso
// measures nothing. The fake windows the data the way VirtuosoMockContext does: a fixed viewport,
// list rows of the declared height, grid rows one card tall.
const viewport = vi.hoisted(() => ({
  height: 600,
  width: 1000,
  cell: 200,
  list: null as ScrollerProps | null,
  grid: null as ScrollerProps | null,
}));

vi.mock("react-virtuoso", async () => {
  const { createElement: h } = await import("react");

  function renderWindow(props: ScrollerProps, start: number, count: number) {
    const { data = [], components = {}, context } = props;
    const rows = data.slice(start, start + count).map((item, offset) =>
      h(
        "div",
        {
          key: props.computeItemKey(start + offset, item, context),
          "data-index": start + offset,
        },
        props.itemContent(start + offset, item, context) as never,
      ),
    );
    return h(
      "div",
      null,
      components.Header ? h(components.Header, { context }) : null,
      h("div", { className: props.listClassName as string | undefined }, rows),
      components.Footer ? h(components.Footer, { context }) : null,
    );
  }

  return {
    Virtuoso: (props: ScrollerProps) => {
      // The list declares its row height; the grid's card rows are measured.
      const rowHeight = props.fixedItemHeight ?? viewport.cell;
      if (props.fixedItemHeight === undefined) viewport.grid = props;
      else viewport.list = props;
      const last = Math.max((props.data?.length ?? 0) - 1, 0);
      const start = Math.min(props.initialTopMostItemIndex ?? 0, last);
      return renderWindow(props, start, Math.ceil(viewport.height / rowHeight));
    },
  };
});

vi.mock("@/shared/hooks/useElementWidth", () => ({
  useElementWidth: () => [{ current: null }, viewport.width],
}));

vi.mock("@/features/files/components/list/FileCard", async () => {
  const { createElement: h } = await import("react");
  return {
    FileCard: ({ file, viewMode }: { file: SerializedFile; viewMode: string }) =>
      h("span", { "data-file": file.id }, viewMode),
  };
});
vi.mock("@/features/files/components/list/FolderCard", async () => {
  const { createElement: h } = await import("react");
  return {
    FolderCard: ({ folder }: { folder: SerializedTreeNode }) =>
      h("span", { "data-folder": folder.id }, folder.name),
  };
});

const { listFiles } = vi.hoisted(() => ({ listFiles: vi.fn() }));
vi.mock("@/features/files/api/filesApi", () => ({ filesApi: { listFiles } }));

const ROOT: FileListParams = {
  folderId: null,
  viewScope: "all",
  sortBy: "updated_at",
  sortOrder: "desc",
  filter: null,
};
const ROOT_KEY = fileListKey(ROOT);
const AUTH = { currentOrganizationId: "org", user: { id: "me" } };

function fileRow(id: string): SerializedFile {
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
  };
}

function ids(count: number): string[] {
  return Array.from({ length: count }, (_, i) => `f${i}`);
}

/** A store whose root list has loaded `loaded` rows and is shown on the Files page. */
function storeWith(loaded: string[], nextCursor: string | null, totalCount = loaded.length) {
  const store = configureStore({
    reducer: { files: filesReducer, auth: (state = AUTH) => state },
    // Ten thousand rows make the dev-only state checks slow and noisy.
    middleware: (getDefault) => getDefault({ serializableCheck: false, immutableCheck: false }),
  });
  store.dispatch(setActiveFileList({ key: ROOT_KEY, now: Date.now() }));
  store.dispatch(fetchFilesPage.pending("seed", { params: ROOT }));
  store.dispatch(
    fetchFilesPage.fulfilled(
      {
        files: loaded.map(fileRow),
        nextCursor,
        totalCount,
        totalCountCapped: false,
        fetchedAt: Date.now(),
      },
      "seed",
      { params: ROOT },
    ),
  );
  return store;
}

type TestStore = ReturnType<typeof storeWith>;

function itemsContext(folders: string[] = []): FilesItemsContext {
  const allowed = () => true;
  return {
    folders: folders.map((id) => ({ id, name: `Folder ${id}` }) as SerializedTreeNode),
    viewScope: "all",
    sizeConfig: { cardMinWidth: 140, iconSize: 48, gap: 16, showDetails: true },
    isSelectMode: false,
    selectedFiles: new Set(),
    selectedFolders: new Set(),
    currentFileId: null,
    pendingRenameFolderId: null,
    fileActions: {
      onSelect: vi.fn(),
      onOpen: vi.fn(),
      onDelete: vi.fn(),
      onDownload: vi.fn(),
      onShare: vi.fn(),
      onRename: vi.fn(),
      onUpdateTags: vi.fn(),
      onMove: vi.fn(),
      onToggleCheck: vi.fn(),
      canShare: allowed,
      canDelete: allowed,
      canEdit: allowed,
    },
    folderActions: {
      onOpen: vi.fn(),
      onDelete: vi.fn(),
      onDownload: vi.fn(),
      onShare: vi.fn(),
      onRename: vi.fn(),
      onMove: vi.fn(),
      onToggleCheck: vi.fn(),
      canModify: allowed,
      onAutoRenameResolved: vi.fn(),
    },
  };
}

function render(store: TestStore, view: "list" | "grid", folders: string[] = []): string {
  const { files } = store.getState();
  const list = files.lists[ROOT_KEY];
  const rows = list.ids.map((id) => files.filesById[id]);
  const View = view === "list" ? FilesListView : FilesGridView;
  return renderToStaticMarkup(
    createElement(Provider, {
      store,
      children: createElement(View, {
        listKey: ROOT_KEY,
        list,
        files: rows,
        context: itemsContext(folders),
      }),
    }),
  );
}

function renderedFiles(markup: string): string[] {
  return [...markup.matchAll(/data-file="([^"]+)"/g)].map((match) => match[1]);
}

function page(rowIds: string[]) {
  return create(ListFilesResponseSchema, {
    files: rowIds.map((id) => create(FileSchema, { id, organizationId: "org", ownerId: "me" })),
  });
}

beforeEach(() => {
  listFiles.mockReset();
  viewport.list = null;
  viewport.grid = null;
});

describe("virtualised list view", () => {
  it("mounts only the rows that fit the viewport for ten thousand loaded files", () => {
    const store = storeWith(ids(10_000), "after-f9999", 50_000);

    const markup = render(store, "list", ["d1", "d2"]);

    expect(viewport.list?.fixedItemHeight).toBe(LIST_ROW_HEIGHT);
    expect(viewport.list?.data).toHaveLength(10_002);
    const rows = renderedFiles(markup);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length + 2).toBeLessThanOrEqual(Math.ceil(viewport.height / LIST_ROW_HEIGHT));
    expect(rows[0]).toBe("f0");
    expect(markup).toContain('data-folder="d1"');
    expect(markup).toContain('data-folder="d2"');
  });

  it("windows folder rows like file rows instead of mounting them all in the header", () => {
    const folders = Array.from({ length: 500 }, (_, i) => `d${i}`);
    const store = storeWith(ids(100), null);

    const markup = render(store, "list", folders);

    const mountedFolders = [...markup.matchAll(/data-folder="/g)].length;
    expect(mountedFolders).toBeLessThanOrEqual(Math.ceil(viewport.height / LIST_ROW_HEIGHT));
    expect(viewport.list?.data?.[0]).toMatchObject({ kind: "folder" });
    expect(viewport.list?.data?.[500]).toMatchObject({ kind: "file", file: { id: "f0" } });
  });

  it("asks for the next page once when the end is reached twice while it loads", async () => {
    let answer!: (value: ReturnType<typeof page>) => void;
    listFiles.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const store = storeWith(ids(100), "after-f99", 101);
    render(store, "list");

    viewport.list?.endReached?.(99);
    viewport.list?.endReached?.(99);

    expect(listFiles).toHaveBeenCalledOnce();
    expect(listFiles.mock.calls[0][0]).toMatchObject({ cursor: "after-f99" });
    expect(store.getState().files.lists[ROOT_KEY].status).toBe("loadingMore");
    expect(render(store, "list")).toContain("Loading more files");

    answer(page(["f100"]));
    await vi.waitFor(() => expect(store.getState().files.lists[ROOT_KEY].ids).toHaveLength(101));
    viewport.list?.endReached?.(100);
    expect(listFiles).toHaveBeenCalledOnce();
  });

  it("offers a retry instead of refetching on scroll after a page fails", async () => {
    listFiles.mockRejectedValueOnce(new Error("offline"));
    const store = storeWith(ids(100), "after-f99", 200);
    render(store, "list");

    viewport.list?.endReached?.(99);
    await vi.waitFor(() => expect(store.getState().files.lists[ROOT_KEY].status).toBe("failed"));
    const markup = render(store, "list");
    viewport.list?.endReached?.(99);

    expect(markup).toContain("Could not load more files.");
    expect(markup).toContain("Retry");
    expect(listFiles).toHaveBeenCalledOnce();
  });

  it("reopens a list at the row it was left on and an idle list at the top", () => {
    const store = storeWith(ids(300), null);
    store.dispatch(setFileListScrollIndex({ key: ROOT_KEY, index: 250 }));

    const markup = render(store, "list");
    expect(viewport.list?.initialTopMostItemIndex).toBe(250);
    expect(renderedFiles(markup)[0]).toBe("f250");

    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + FILE_LIST_IDLE_MS + 1);
      render(store, "list");
      expect(viewport.list?.initialTopMostItemIndex).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reopens at the same file when folders come before it", () => {
    const store = storeWith(ids(300), null);
    store.dispatch(setFileListScrollIndex({ key: ROOT_KEY, index: 250 }));

    const markup = render(store, "list", ["d1", "d2", "d3"]);

    expect(viewport.list?.initialTopMostItemIndex).toBe(253);
    expect(renderedFiles(markup)[0]).toBe("f250");
  });
});

describe("virtualised grid view", () => {
  // The context's cards are at least 140px wide with 16px between them.
  const perRow = gridColumns(viewport.width, 140, 16);
  const rowsInView = Math.ceil(viewport.height / viewport.cell);

  it("mounts only the cards that fit the viewport and pages once at the end", () => {
    listFiles.mockReturnValue(new Promise(() => {}));
    const store = storeWith(ids(10_000), "after-f9999", 50_000);

    const markup = render(store, "grid", ["d1"]);
    const lastRow = (viewport.grid?.data?.length ?? 0) - 1;
    viewport.grid?.endReached?.(lastRow);
    viewport.grid?.endReached?.(lastRow);

    const cards = renderedFiles(markup);
    expect(cards.length).toBeGreaterThan(0);
    expect(cards.length).toBeLessThanOrEqual(perRow * rowsInView);
    expect(markup).toContain('data-folder="d1"');
    expect(markup).toContain(`repeat(${perRow}, minmax(0, 1fr))`);
    expect(listFiles).toHaveBeenCalledOnce();
  });

  it("puts folders on their own rows so files start on a fresh row", () => {
    const folders = Array.from({ length: perRow + 1 }, (_, i) => `d${i}`);
    const store = storeWith(ids(perRow + 1), null);

    render(store, "grid", folders);

    const rows = viewport.grid?.data as GridRow[];
    expect(rows.map((row) => row.kind)).toEqual(["folders", "folders", "files", "files"]);
    expect(rows[1]).toMatchObject({ folders: [{ id: `d${perRow}` }] });
    expect(rows[2].kind === "files" && rows[2].files[0].id).toBe("f0");
  });

  it("windows folder rows like file rows instead of mounting them all in the header", () => {
    const folders = Array.from({ length: 600 }, (_, i) => `d${i}`);
    const store = storeWith(ids(100), null);

    const markup = render(store, "grid", folders);

    const mountedFolders = [...markup.matchAll(/data-folder="/g)].length;
    expect(mountedFolders).toBeLessThanOrEqual(perRow * rowsInView);
  });

  it("pages from the rendered range when endReached misses the first scroll", () => {
    listFiles.mockReturnValue(new Promise(() => {}));
    const store = storeWith(ids(100), "after-f99", 300);
    render(store, "grid");
    const rangeChanged = viewport.grid?.rangeChanged as (range: object) => void;
    const lastRow = Math.ceil(100 / perRow) - 1;

    rangeChanged({ startIndex: 4, endIndex: 8 });
    expect(listFiles).not.toHaveBeenCalled();
    rangeChanged({ startIndex: lastRow - 2, endIndex: lastRow });
    rangeChanged({ startIndex: lastRow - 1, endIndex: lastRow });
    viewport.grid?.endReached?.(lastRow);

    expect(listFiles).toHaveBeenCalledOnce();
    expect(listFiles.mock.calls[0][0]).toMatchObject({ cursor: "after-f99" });
  });

  it("reopens at the row of the card the list was left on", () => {
    const store = storeWith(ids(300), null);
    store.dispatch(setFileListScrollIndex({ key: ROOT_KEY, index: 123 }));

    const markup = render(store, "grid", ["d1"]);

    const row = 1 + Math.floor(123 / perRow);
    expect(viewport.grid?.initialTopMostItemIndex).toBe(row);
    expect(renderedFiles(markup)[0]).toBe(`f${(row - 1) * perRow}`);
  });
});
