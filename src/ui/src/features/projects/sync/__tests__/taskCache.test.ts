import "fake-indexeddb/auto";
import { openDB } from "idb";
import { create } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { TaskSchema } from "@uniffy/proto/projects/v1/projects_pb";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { projectsApi } from "@/features/projects/api/projectsApi";
import {
  clearStoredTasks,
  dropStoredTasks,
  keepStoredProjects,
  loadStoredTasks,
  storeTaskPage,
  type TaskCachePage,
  type TaskCacheScope,
} from "@/features/projects/sync/taskCache";
import { makeTask } from "@/features/projects/utils/__tests__/taskFixtures";
import type { SerializedTag } from "@/features/tags";
import {
  initStorageEncryption,
  teardownStorageEncryption,
} from "@/shared/crypto/storageEncryption";

const client = vi.hoisted(() => ({ syncProjectTasks: vi.fn() }));
vi.mock("@connectrpc/connect", async (original) => ({
  ...(await original<typeof import("@connectrpc/connect")>()),
  createClient: () => client,
}));

const DATABASE = "uniffy-project-tasks";
const SECRET = "Acquire the competitor";
const scope: TaskCacheScope = { organizationId: "org", userId: "user", projectId: "project" };

const page = (ids: string[], overrides: Partial<TaskCachePage> = {}): TaskCachePage => ({
  tasks: ids.map((id) => makeTask({ id, title: `${SECRET} ${id}` })),
  tags: [],
  removedTaskIds: [],
  cursor: `after-${ids.join("-")}`,
  complete: true,
  ...overrides,
});
const first = (target: TaskCacheScope, ...ids: string[]) =>
  storeTaskPage(target, page(ids), { replace: true });
const titles = async (target = scope) =>
  (await loadStoredTasks(target))?.tasks.map((task) => task.title.slice(SECRET.length + 1)) ?? null;

async function rows(store: "sets" | "chunks") {
  const db = await openDB(DATABASE);
  const all = await db.getAll(store);
  db.close();
  return all;
}

async function patchSet(changes: Record<string, unknown>) {
  const db = await openDB(DATABASE);
  const [row] = await db.getAll("sets");
  await db.put("sets", { ...row, ...changes });
  db.close();
}

/** The module as another tab of the same browser runs it: same storage, own memory. */
async function otherTab() {
  vi.resetModules();
  const encryption = await import("@/shared/crypto/storageEncryption");
  await encryption.initStorageEncryption(new Uint8Array(32).fill(7), "user");
  return import("@/features/projects/sync/taskCache");
}

beforeAll(async () => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("BroadcastChannel", undefined);
  await initStorageEncryption(new Uint8Array(32).fill(7), "user");
});
afterAll(() => {
  teardownStorageEncryption();
  vi.unstubAllGlobals();
});
beforeEach(async () => {
  await clearStoredTasks("user");
  await clearStoredTasks("other");
});

describe("stored project tasks", () => {
  it("replays the pages in order with the cursor of the last one", async () => {
    const tag = { id: "tag", name: "Launch" } as SerializedTag;
    await storeTaskPage(scope, page(["a", "b"], { complete: false }), { replace: true });
    await storeTaskPage(scope, page(["c"], { tags: [tag] }), { replace: false });
    const renamed = [makeTask({ id: "a", title: `${SECRET} renamed` })];
    await storeTaskPage(
      scope,
      page([], { tasks: renamed, removedTaskIds: ["b"], cursor: "last" }),
      { replace: false },
    );
    const stored = await loadStoredTasks(scope);
    expect(stored).toMatchObject({ cursor: "last", complete: true, tags: [tag] });
    expect(await titles()).toEqual(["renamed", "c"]);
  });

  it("tells an interrupted load from a finished one", async () => {
    await storeTaskPage(scope, page(["a"], { complete: false }), { replace: true });
    expect(await loadStoredTasks(scope)).toMatchObject({ cursor: "after-a", complete: false });
  });

  it("starts over with the first page of a snapshot", async () => {
    await first(scope, "a", "b");
    await first(scope, "c");
    expect(await titles()).toEqual(["c"]);
    expect(await rows("chunks")).toHaveLength(1);
  });

  it("leaves nothing readable on the device", async () => {
    await first(scope, "a");
    const [chunk] = await rows("chunks");
    const text = new TextDecoder().decode(chunk.data);
    expect(text).not.toContain(SECRET);
    expect(JSON.stringify(await rows("sets"))).not.toContain(SECRET);
  });

  it("refuses a chunk copied under another project", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const other = { ...scope, projectId: "other" };
    await first(scope, "a");
    await first(other, "b");
    const db = await openDB(DATABASE);
    const chunks = await db.getAll("chunks");
    const stolen = chunks.find((chunk) => chunk.key.endsWith(":project"));
    await db.put("chunks", { ...stolen, key: "user:org:other" });
    db.close();
    expect(await loadStoredTasks(other)).toBeNull();
    expect(await titles()).toEqual(["a"]);
  });

  it("keeps users, organizations and projects apart", async () => {
    await first(scope, "a");
    expect(await loadStoredTasks({ ...scope, userId: "other" })).toBeNull();
    expect(await loadStoredTasks({ ...scope, organizationId: "other" })).toBeNull();
    expect(await loadStoredTasks({ ...scope, projectId: "other" })).toBeNull();
  });

  it("clears one project, one organization or one user", async () => {
    const second = { ...scope, projectId: "second" };
    const elsewhere = { ...scope, organizationId: "org-2" };
    const colleague = { ...scope, userId: "other" };
    const all = [scope, second, elsewhere, colleague];
    const left = async () =>
      Promise.all(all.map(async (target) => (await titles(target)) !== null));
    for (const target of all) await first(target, "a");

    await dropStoredTasks(scope);
    expect(await left()).toEqual([false, true, true, true]);
    await clearStoredTasks("user", "org");
    expect(await left()).toEqual([false, false, true, true]);
    await clearStoredTasks("user");
    expect(await left()).toEqual([false, false, false, true]);
    expect(await rows("chunks")).toHaveLength(1);
  });

  it("drops a write that a clear overtakes", async () => {
    const writing = first(scope, "a");
    await clearStoredTasks("user");
    await writing;
    expect(await rows("sets")).toEqual([]);
    expect(await rows("chunks")).toEqual([]);
  });

  it("drops the projects the list no longer names", async () => {
    await first(scope, "a");
    await first({ ...scope, projectId: "lost" }, "b");
    await first({ ...scope, organizationId: "org-2", projectId: "elsewhere" }, "c");
    await keepStoredProjects(scope, ["project", "never-stored"]);
    expect((await rows("sets")).map((row) => row.projectId).sort()).toEqual([
      "elsewhere",
      "project",
    ]);
  });

  it("does not add to a log that another tab has moved on", async () => {
    await first(scope, "a");
    const other = await otherTab();
    await other.loadStoredTasks(scope);
    await other.storeTaskPage(scope, page(["b"], { cursor: "theirs" }), { replace: false });
    await storeTaskPage(scope, page(["c"], { cursor: "mine" }), { replace: false });
    expect(await loadStoredTasks(scope)).toMatchObject({ cursor: "theirs" });
    expect(await titles()).toEqual(["a", "b"]);
  });

  it("folds a long log without losing a change", async () => {
    await first(scope, "a", "b");
    for (let turn = 1; turn <= 205; turn += 1) {
      const tasks = [makeTask({ id: "a", title: `${SECRET} turn ${turn}` })];
      await storeTaskPage(scope, page([], { tasks, cursor: `c${turn}` }), { replace: false });
    }
    expect((await rows("chunks")).length).toBeLessThan(10);
    expect(await titles()).toEqual(["turn 205", "b"]);
    expect(await loadStoredTasks(scope)).toMatchObject({ cursor: "c205", complete: true });
  });

  it("forgets a copy whose cursor the server would refuse, or of another shape", async () => {
    await first(scope, "a");
    await patchSet({ savedAt: Date.now() - 8 * 24 * 60 * 60 * 1000 });
    expect(await loadStoredTasks(scope)).toBeNull();
    expect(await rows("chunks")).toEqual([]);

    await first(scope, "a");
    await patchSet({ format: "older" });
    expect(await loadStoredTasks(scope)).toBeNull();
  });

  it("forgets a copy with a missing page instead of showing it with a gap", async () => {
    await first(scope, "a");
    await storeTaskPage(scope, page(["b"]), { replace: false });
    const db = await openDB(DATABASE);
    await db.delete("chunks", ["user:org:project", 0]);
    db.close();
    expect(await loadStoredTasks(scope)).toBeNull();
  });

  it("stores nothing without Web Crypto and does not fail over it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    warn.mockClear();
    const secure = crypto;
    vi.stubGlobal("crypto", { getRandomValues: secure.getRandomValues.bind(secure) });
    try {
      await first(scope, "a");
      expect(await loadStoredTasks(scope)).toBeNull();
      await clearStoredTasks("user");
    } finally {
      vi.stubGlobal("crypto", secure);
    }
    expect(await rows("sets")).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });
});

// Tasks are stored in the shape the views use, so a copy of another shape must not be read back.
it("fails when the shape of a task changes, so TASK_SHAPE is raised with it", async () => {
  const time = timestampFromDate(new Date(0));
  client.syncProjectTasks.mockResolvedValue({
    tasks: [create(TaskSchema, { id: "a", createdAt: time, updatedAt: time })],
    removedTaskIds: [],
  });
  const { tasks } = await projectsApi.syncTasks("project", "org", "");
  expect({ shape: 1, keys: Object.keys(tasks[0]).sort().join(" ") }).toEqual({
    shape: 1,
    keys:
      "assigneeIds blockedByTaskIds completedAt createdAt deletedAt description dueDate " +
      "estimatedMinutes fieldValues id isMilestone number organizationId outgoingReferences " +
      "ownerId parentId priority projectId recurrenceRule sortOrder sprintId startDate status " +
      "tagIds taskType timeSpentMinutes title updatedAt urn",
  });
});
