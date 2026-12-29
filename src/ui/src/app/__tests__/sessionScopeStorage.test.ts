import { combineReducers } from "@reduxjs/toolkit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RootState } from "@/app/store";
import { create } from "@bufbuild/protobuf";
import { FileSchema } from "@uniffy/proto/files/v1/files_pb";
import { setCredentials } from "@/features/auth/store/authSlice";

const FILES_VIEW_KEY = "uniffy-files-view";
const RUN_KEY = "uniffy.agentRuntime.activeRunId";

function storage() {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
}

function credentials(organizationId: string | null) {
  return setCredentials({
    user: { id: "user-b" } as Parameters<typeof setCredentials>[0]["user"],
    accessToken: "access",
    refreshToken: "refresh",
    organizationId: organizationId ?? undefined,
  });
}

async function fixture() {
  vi.resetModules();
  const local = storage();
  const session = storage();
  local.setItem(
    FILES_VIEW_KEY,
    JSON.stringify({
      viewMode: "grid",
      activeFilterId: "filter-stale",
      activeFilterName: "Device-wide filter",
      activeFilterCriteria: { tagIds: ["tag-stale"] },
    }),
  );
  session.setItem(RUN_KEY, "run-at-boot");
  vi.stubGlobal("localStorage", local);
  vi.stubGlobal("window", { sessionStorage: session });
  const { withSessionScope } = await import("@/app/sessionScope");
  const files = await import("@/features/files/store/filesSlice");
  const agents = await import("@/features/agents/store/agentMessagesSlice");
  const { selectActiveFileListParams } = await import("@/features/files/store/selectors");
  const { projectsUiReducer } = await import("@/features/projects/store/projectsUiSlice");
  const reducer = withSessionScope(
    combineReducers({
      files: files.filesReducer,
      agentMessages: agents.agentMessagesReducer,
      projectsUi: projectsUiReducer,
      auth: (state = { user: { id: "user-b" } }) => state,
    }),
  );
  return { local, session, files, agents, reducer, selectActiveFileListParams };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe.each(["auth/logout", "auth/resetOrganizationScope"])("%s storage cleanup", (type) => {
  let context: Awaited<ReturnType<typeof fixture>>;
  beforeEach(async () => {
    context = await fixture();
  }, 30_000);

  it("resets the tab's filter and retains layout and sorting", async () => {
    const { reducer, files, local, selectActiveFileListParams } = context;
    const { fileToPlain } = await import("@/features/files/store/filesThunks");
    let state = reducer(undefined, { type: "init" });
    expect(state.files.activeFilter).toEqual({ id: null, name: null, criteria: null });
    expect(JSON.parse(local.getItem(FILES_VIEW_KEY)!)).toEqual({
      viewMode: "grid",
      iconSize: 1,
      sortBy: "updated_at",
      sortOrder: "desc",
    });

    state = reducer(state, credentials("org-a"));
    state = reducer(
      state,
      files.setActiveFilter({ id: "filter-a", name: "Org A", criteria: { tagIds: ["tag-a"] } }),
    );
    state = reducer(state, files.setViewMode("list"));
    state = reducer(state, files.setIconSize(3));
    state = reducer(state, files.setSortBy("filename"));
    state = reducer(state, files.setSortOrder("asc"));
    state = reducer(state, files.setCurrentFile("file-a"));
    state = reducer(state, files.setActiveFileList({ key: "org-a-list", now: 1 }));
    state = reducer(state, { type });

    expect(state.files.activeFilter).toEqual({ id: null, name: null, criteria: null });
    expect(state.files.filterScope).toBeNull();
    expect(state.files.currentFileId).toBeNull();
    expect(state.files.activeListKey).toBeNull();
    expect(state.files.lists).toEqual({});
    expect(state.files.viewMode).toBe("list");
    expect(state.files.iconSize).toBe(3);
    expect(state.files.filters).toMatchObject({ sortBy: "filename", sortOrder: "asc" });
    expect(JSON.parse(local.getItem(FILES_VIEW_KEY)!)).toEqual({
      viewMode: "list",
      iconSize: 3,
      sortBy: "filename",
      sortOrder: "asc",
    });
    state = reducer(
      state,
      files.setFile(
        fileToPlain(
          create(FileSchema, {
            id: "file-b",
            filename: "B.txt",
            mimeType: "text/plain",
            ownerId: "user-b",
            tags: [{ id: "tag-b" }],
            isDeleted: false,
          }),
        ),
      ),
    );
    expect(state.files.filesById).toHaveProperty("file-b");
    // The org A filter stays behind, so the next listing asks the server for every file.
    expect(selectActiveFileListParams(state as unknown as RootState).filter).toBeNull();
  });

  it("does not restore a cleared run ID from startup or keep a later stored ID", async () => {
    const { reducer, agents, session } = context;
    let state = reducer(undefined, { type: "init" });
    expect(state.agentMessages.activeRunId).toBeNull();
    state = reducer(state, { type });
    expect(state.agentMessages.activeRunId).toBeNull();
    expect(session.getItem(RUN_KEY)).toBeNull();

    state = reducer(state, agents.runIdReceived("run-current"));
    state = reducer(state, { type });
    expect(state.agentMessages.activeRunId).toBeNull();
    expect(session.getItem(RUN_KEY)).toBeNull();
  });
});

describe("files filter scope", () => {
  it("takes a filter read back from the device only for the organization the tab is in", async () => {
    const { reducer, files, local } = await fixture();
    const filter = { id: "filter-a", name: "Org A", criteria: { tagIds: ["tag-a"] } };
    const restored = files.restoreActiveFilter({
      scope: { organizationId: "org-a", userId: "user-b" },
      filter,
    });

    let state = reducer(undefined, credentials("org-b"));
    state = reducer(state, restored);
    expect(state.files.activeFilter.id).toBeNull();

    state = reducer(state, { type: "auth/resetOrganizationScope" });
    state = reducer(state, credentials("org-a"));
    state = reducer(state, restored);
    expect(state.files.activeFilter).toEqual(filter);

    state = reducer(state, credentials(null));
    expect(state.files.filterScope).toBeNull();
    expect(state.files.activeFilter.criteria).toBeNull();
    expect(local.length).toBe(1);
  });
});
