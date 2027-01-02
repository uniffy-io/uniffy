import { combineReducers, configureStore } from "@reduxjs/toolkit";
import { Code, ConnectError } from "@connectrpc/connect";
import { ContentType } from "@uniffy/proto/common/v1/common_pb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppDispatch, RootState } from "@/app/store";
import { withSessionScope } from "@/app/sessionScope";
import { sessionScopeMiddleware } from "@/app/sessionScopeMiddleware";
import { resetOrganizationScope } from "@/features/auth/store/authActions";
import { emitContentAccessChanged } from "@/features/notifications/contentAccessEmitter";
import { emitContentChanged } from "@/features/notifications/contentChangedEmitter";
import { projectsApi, type TaskSyncPage } from "@/features/projects/api/projectsApi";
import {
  optimisticUpdateTask,
  projectsReducer,
  selectTaskSet,
} from "@/features/projects/store/projectsSlice";
import { projectsUiReducer } from "@/features/projects/store/projectsUiSlice";
import { fetchProjects, updateTask } from "@/features/projects/store/projectsThunks";
import {
  dropStoredTasks,
  loadStoredTasks,
  storeTaskPage,
  type StoredTaskSet,
} from "@/features/projects/sync/taskCache";
import {
  projectAccessChanged,
  requestTaskSync,
  watchProjectTasks,
} from "@/features/projects/sync/taskSync";
import type { Project, Task } from "@/features/projects/types/project";
import { makeTask } from "@/features/projects/utils/__tests__/taskFixtures";
import { tagsReducer } from "@/features/tags";
import { nextTask } from "@/shared/utils/nextTask";

vi.mock("@/features/projects/api/projectsApi", () => ({
  projectsApi: { syncTasks: vi.fn(), listProjects: vi.fn(), updateTask: vi.fn() },
}));
vi.mock("@/features/projects/sync/taskCache", () => ({
  loadStoredTasks: vi.fn(),
  storeTaskPage: vi.fn(),
  dropStoredTasks: vi.fn(),
  keepStoredProjects: vi.fn(),
}));

const PROJECT = "proj-1";
const project = { id: PROJECT, fieldDefinitions: [] } as unknown as Project;

type Answer = Partial<TaskSyncPage> | Error;
interface Call {
  cursor: string;
  answer: (page: Answer) => Promise<void>;
}

let calls: Call[] = [];
const endSessions: (() => void)[] = [];
const releases: (() => void)[] = [];
let visibility: DocumentVisibilityState = "visible";

const task = (id: string, overrides: Partial<Task> = {}) =>
  makeTask({ id, updatedAt: "2026-12-01T00:00:00.000Z", ...overrides });
const tasks = (count: number, prefix = "t") =>
  Array.from({ length: count }, (_, index) => task(`${prefix}${index}`));

function makeStore() {
  const reducer = combineReducers({
    auth: () => ({ currentOrganizationId: "org", user: { id: "user" } }),
    projects: projectsReducer,
    projectsUi: projectsUiReducer,
    tags: tagsReducer,
  });
  const store = configureStore({
    reducer: withSessionScope(reducer as never) as unknown as typeof reducer,
    middleware: (defaults) =>
      defaults({ serializableCheck: false, immutableCheck: false }).prepend(sessionScopeMiddleware),
  });
  const dispatch = store.dispatch as AppDispatch;
  endSessions.push(() => dispatch(resetOrganizationScope()));
  dispatch(fetchProjects.fulfilled([project], "list"));
  const state = () => store.getState() as unknown as RootState;
  return {
    dispatch,
    set: () => selectTaskSet(PROJECT)(state()),
    ids: () => Object.keys(state().projects.tasks).sort(),
    title: (id: string) => state().projects.tasks[id]?.title,
    open: () => {
      const release = watchProjectTasks(dispatch, PROJECT);
      releases.push(release);
      return release;
    },
  };
}

const settle = async () => {
  await vi.advanceTimersByTimeAsync(0);
  await nextTask();
  await vi.advanceTimersByTimeAsync(0);
};
const tasksChanged = () =>
  emitContentAccessChanged({
    contentType: ContentType.PROJECT,
    contentId: PROJECT,
    action: "tasks_changed",
  });

/** A store with the project loaded, its first read answered. */
async function synced(...held: Task[]) {
  const store = makeStore();
  store.open();
  await settle();
  await calls[0].answer({ tasks: held, cursor: "c1" });
  calls = [];
  return store;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0);
  calls = [];
  visibility = "visible";
  vi.stubGlobal("window", new EventTarget());
  const tab = new EventTarget();
  Object.defineProperty(tab, "visibilityState", { get: () => visibility });
  vi.stubGlobal("document", tab);
  vi.mocked(loadStoredTasks).mockResolvedValue(null);
  vi.mocked(storeTaskPage).mockResolvedValue(undefined);
  vi.mocked(projectsApi.listProjects).mockResolvedValue({ projects: [project], protoProjects: [] });
  vi.mocked(projectsApi.syncTasks).mockImplementation(
    (_projectId, _organizationId, cursor) =>
      new Promise((resolve, reject) => {
        calls.push({
          cursor,
          answer: async (page) => {
            if (page instanceof Error) reject(page);
            else {
              resolve({
                tasks: [],
                protoTasks: [],
                removedTaskIds: [],
                cursor: "next",
                hasMore: false,
                reset: false,
                ...page,
              });
            }
            await settle();
          },
        });
      }),
  );
});

afterEach(async () => {
  for (const release of releases.splice(0)) release();
  // Reads left open belong to the test that asked for them.
  for (const end of endSessions.splice(0)) end();
  await settle();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("cold open", () => {
  it("shows pages as they arrive and is complete only after the last", async () => {
    const { open, set, ids } = makeStore();
    open();
    await settle();
    await calls[0].answer({ tasks: tasks(2), cursor: "c1", hasMore: true });
    expect(ids()).toHaveLength(2);
    expect(set()).toMatchObject({ cursor: "c1", complete: false, received: 2 });

    expect(calls[1].cursor).toBe("c1");
    await calls[1].answer({ tasks: tasks(1, "u"), removedTaskIds: ["t0"], cursor: "c2" });
    expect(ids()).toEqual(["t1", "u0"]);
    expect(set()).toMatchObject({ cursor: "c2", complete: true });
    expect(calls).toHaveLength(2);
  });

  it("holds pages back until they double what is shown", async () => {
    const { open, set, ids } = makeStore();
    open();
    await settle();
    const shown: number[] = [];
    for (let page = 0; page < 8; page += 1) {
      await calls[page].answer({
        tasks: tasks(10, `p${page}-`),
        cursor: `c${page}`,
        hasMore: true,
      });
      shown.push(ids().length);
    }
    expect(shown).toEqual([10, 20, 20, 40, 40, 40, 40, 80]);
    expect(set()?.received).toBe(80);
  });

  it("lets a later page of one batch overrule an earlier one", async () => {
    const { open, ids, title } = makeStore();
    open();
    await settle();
    await calls[0].answer({ tasks: tasks(9), cursor: "c1", hasMore: true });
    await calls[1].answer({ tasks: [task("x"), task("y")], cursor: "c2", hasMore: true });
    await calls[2].answer({ removedTaskIds: ["x"], cursor: "c3", hasMore: true });
    await calls[3].answer({ tasks: [task("y", { title: "Later" })], cursor: "c4" });
    expect(ids()).not.toContain("x");
    expect(title("y")).toBe("Later");
  });

  it("stores each page with its cursor, the first one in place of any older copy", async () => {
    const { open } = makeStore();
    open();
    await settle();
    await calls[0].answer({ tasks: tasks(1), cursor: "c1", hasMore: true });
    await calls[1].answer({ tasks: tasks(1, "u"), cursor: "c2" });
    const scope = { organizationId: "org", userId: "user", projectId: PROJECT };
    const stored = vi.mocked(storeTaskPage).mock.calls;
    expect(stored.map(([target]) => target)).toEqual([scope, scope]);
    expect(stored.map(([, page]) => [page.cursor, page.complete])).toEqual([
      ["c1", false],
      ["c2", true],
    ]);
    expect(stored.map(([, , options]) => options.replace)).toEqual([true, false]);
  });

  it("stops when the project is closed and goes on from there when it opens again", async () => {
    const { open, set, ids } = makeStore();
    const close = open();
    await settle();
    close();
    await calls[0].answer({ tasks: tasks(2), cursor: "c1", hasMore: true });
    expect(calls).toHaveLength(1);
    expect(set()).toMatchObject({ cursor: "c1", complete: false });

    open();
    await settle();
    expect(calls[1].cursor).toBe("c1");
    await calls[1].answer({ tasks: tasks(1, "u"), cursor: "c2" });
    expect(ids()).toHaveLength(3);
  });

  it("keeps what arrived when a page fails, and a retry goes on from there", async () => {
    const { open, set, ids, dispatch } = makeStore();
    open();
    await settle();
    await calls[0].answer({ tasks: tasks(4), cursor: "c1", hasMore: true });
    await calls[1].answer({ tasks: tasks(1, "u"), cursor: "c2", hasMore: true });
    await calls[2].answer(new ConnectError("offline", Code.Unavailable));
    expect(ids()).toHaveLength(5);
    expect(set()).toMatchObject({ cursor: "c2", complete: false, failed: true });

    dispatch(requestTaskSync(PROJECT));
    await settle();
    expect(calls[3].cursor).toBe("c2");
    await calls[3].answer({ cursor: "c3" });
    expect(set()).toMatchObject({ complete: true, failed: false });
  });
});

describe("warm open", () => {
  const stored = (held: Task[], complete = true): StoredTaskSet => ({
    tasks: held,
    tags: [],
    cursor: "stored",
    complete,
  });

  it("shows the stored copy first and asks only for what changed since", async () => {
    vi.mocked(loadStoredTasks).mockResolvedValue(stored([task("a"), task("b")]));
    const { open, set, ids } = makeStore();
    open();
    await settle();
    expect(ids()).toEqual(["a", "b"]);
    expect(set()?.complete).toBe(true);
    expect(calls.map((call) => call.cursor)).toEqual(["stored"]);
    await calls[0].answer({ tasks: [task("c")], removedTaskIds: ["a"], cursor: "c1" });
    expect(ids()).toEqual(["b", "c"]);
    expect(calls).toHaveLength(1);
  });

  it("does not call a project empty on the word of a stored copy", async () => {
    vi.mocked(loadStoredTasks).mockResolvedValue(stored([]));
    const { open, set } = makeStore();
    open();
    await settle();
    expect(set()?.complete).toBe(false);
    await calls[0].answer({});
    expect(set()?.complete).toBe(true);
  });

  it("starts over when the server resets the cursor", async () => {
    vi.mocked(loadStoredTasks).mockResolvedValue(stored([task("gone"), task("kept")]));
    const { open, set, ids } = makeStore();
    open();
    await settle();
    await calls[0].answer({ reset: true, cursor: "" });
    expect(dropStoredTasks).toHaveBeenCalledOnce();
    expect(set()).toMatchObject({ cursor: "", complete: false });
    expect(calls[1].cursor).toBe("");
    await calls[1].answer({ tasks: [task("kept"), task("new")], cursor: "c1" });
    expect(ids()).toEqual(["kept", "new"]);
    expect(vi.mocked(storeTaskPage).mock.calls[0][2]).toEqual({ replace: true });
  });

  it("gives up when even an empty cursor is reset", async () => {
    const { open, set } = makeStore();
    open();
    await settle();
    await calls[0].answer({ reset: true, cursor: "" });
    expect(calls).toHaveLength(1);
    expect(set()?.failed).toBe(true);
  });
});

describe("staying current", () => {
  it("turns a burst of events into one read from the last cursor", async () => {
    const { ids } = await synced(task("a"));
    for (let event = 0; event < 20; event += 1) tasksChanged();
    await vi.advanceTimersByTimeAsync(299);
    expect(calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls.map((call) => call.cursor)).toEqual(["c1"]);
    await calls[0].answer({ tasks: [task("b")], cursor: "c2" });
    expect(ids()).toEqual(["a", "b"]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toHaveLength(1);
  });

  it("reads under a steady stream of events instead of waiting for it to end", async () => {
    await synced(task("a"));
    for (let elapsed = 0; elapsed < 400; elapsed += 50) {
      tasksChanged();
      await vi.advanceTimersByTimeAsync(50);
    }
    expect(calls).toHaveLength(1);
  });

  it("runs one read at a time and one more for what came after it left", async () => {
    const { dispatch } = await synced(task("a"));
    dispatch(requestTaskSync(PROJECT));
    await settle();
    dispatch(requestTaskSync(PROJECT));
    dispatch(requestTaskSync(PROJECT));
    await settle();
    expect(calls).toHaveLength(1);
    await calls[0].answer({ cursor: "c2" });
    expect(calls.map((call) => call.cursor)).toEqual(["c1", "c2"]);
    await calls[1].answer({ cursor: "c3" });
    expect(calls).toHaveLength(2);
  });

  it("ignores events of other projects and view changes", async () => {
    await synced(task("a"));
    const event = { contentType: ContentType.PROJECT, contentId: PROJECT } as const;
    emitContentAccessChanged({ ...event, contentId: "other", action: "tasks_changed" });
    emitContentAccessChanged({ ...event, action: "views_changed" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toHaveLength(0);
  });

  it("reads again when access may have changed on any project", async () => {
    await synced(task("a"));
    emitContentAccessChanged({
      contentType: ContentType.PROJECT,
      contentId: "",
      action: "access_mode_changed",
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toHaveLength(1);
  });

  it("reads again after the event stream reconnects", async () => {
    await synced(task("a"));
    emitContentChanged(null);
    await vi.advanceTimersByTimeAsync(300);
    expect(calls).toHaveLength(1);
  });

  it("leaves a hidden tab alone and catches up when it is shown", async () => {
    await synced(task("a"));
    visibility = "hidden";
    tasksChanged();
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toHaveLength(0);
    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(calls).toHaveLength(1);
  });

  it("re-reads on focus at most once a minute", async () => {
    await synced(task("a"));
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(60_000);
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(calls).toHaveLength(1);
  });

  it("stops listening when the project is closed", async () => {
    await synced(task("a"));
    releases.splice(0).forEach((release) => release());
    tasksChanged();
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls).toHaveLength(0);
  });
});

describe("a local edit in flight", () => {
  const request = { id: "a", title: "Mine" };
  type Written = Awaited<ReturnType<typeof projectsApi.updateTask>>;

  it("stays on screen through a delta and ends on the server's value when refused", async () => {
    const { dispatch, title } = await synced(task("a", { title: "Old" }));
    let refuse!: (error: Error) => void;
    vi.mocked(projectsApi.updateTask).mockReturnValue(
      new Promise<Written>((_, reject) => (refuse = reject)),
    );
    dispatch(optimisticUpdateTask(request));
    const saving = dispatch(updateTask(request));
    tasksChanged();
    await vi.advanceTimersByTimeAsync(300);
    const theirs = task("a", { title: "Theirs", updatedAt: "2026-12-01T00:00:05.000Z" });
    await calls[0].answer({ tasks: [theirs], cursor: "c2" });
    expect(title("a")).toBe("Mine");

    refuse(new Error("Not allowed"));
    await saving;
    expect(title("a")).toBe("Theirs");
  });
});

describe("losing access", () => {
  it("drops the tasks and the stored copy when the server refuses the project", async () => {
    const { ids, set } = await synced(task("a"));
    vi.mocked(projectsApi.listProjects).mockResolvedValue({ projects: [], protoProjects: [] });
    tasksChanged();
    await vi.advanceTimersByTimeAsync(300);
    await calls[0].answer(new ConnectError("no", Code.PermissionDenied));
    expect(ids()).toEqual([]);
    expect(dropStoredTasks).toHaveBeenCalledOnce();
    expect(projectsApi.listProjects).toHaveBeenCalledOnce();
    expect(set()).toBeUndefined();
  });

  it("drops both at once on a revoke, whatever page is open", async () => {
    const { ids, set, dispatch } = await synced(task("a"));
    releases.splice(0).forEach((release) => release());
    dispatch(projectAccessChanged(PROJECT, "revoked"));
    expect(ids()).toEqual([]);
    expect(set()).toBeUndefined();
    expect(dropStoredTasks).toHaveBeenCalledOnce();
  });

  it("asks the server about tasks in memory when the access mode changes", async () => {
    const { dispatch } = await synced(task("a"));
    releases.splice(0).forEach((release) => release());
    dispatch(projectAccessChanged(PROJECT, "access_mode_changed"));
    await settle();
    expect(calls.map((call) => call.cursor)).toEqual(["c1"]);
  });

  it("drops only the stored copy of a project that is not in memory", async () => {
    const { dispatch } = makeStore();
    dispatch(projectAccessChanged(PROJECT, "access_mode_changed"));
    await settle();
    expect(calls).toHaveLength(0);
    expect(dropStoredTasks).toHaveBeenCalledOnce();
  });

  it("keeps the tasks through a passing failure", async () => {
    const { ids, set } = await synced(task("a"));
    tasksChanged();
    await vi.advanceTimersByTimeAsync(300);
    await calls[0].answer(new ConnectError("offline", Code.Unavailable));
    expect(ids()).toEqual(["a"]);
    expect(set()).toMatchObject({ complete: true, cursor: "c1" });
    expect(dropStoredTasks).not.toHaveBeenCalled();
  });
});

it("shows nothing of a read that outlives its organization, and lets the next one start", async () => {
  const { dispatch, open, ids } = makeStore();
  open();
  await settle();
  dispatch(resetOrganizationScope());
  await settle();
  dispatch(requestTaskSync(PROJECT));
  await settle();
  expect(calls).toHaveLength(2);
  await calls[0].answer({ tasks: tasks(1, "late"), cursor: "c1" });
  expect(ids()).toEqual([]);
  expect(storeTaskPage).not.toHaveBeenCalled();
  await calls[1].answer({ tasks: tasks(1), cursor: "c1" });
  expect(ids()).toEqual(["t0"]);
});
