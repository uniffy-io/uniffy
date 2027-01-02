import { Code, ConnectError } from "@connectrpc/connect";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetSessionScope } from "@core/auth/sessionScope";
import type { SerializedTask } from "@features/projects/projectsSerializer";
import { shownTasks, type TaskSet } from "@features/projects/taskSet";
import {
  allTaskSetsChanged,
  dropTaskSet,
  editTaskSet,
  requestTaskSync,
  taskSetChanged,
  taskSetKey,
  taskSyncOptions,
  type TaskFeedPage,
} from "@features/projects/taskSetSync";

const ORG = "org";
const PROJECT = "project";

const task = (id: string, changes: Partial<SerializedTask> = {}) =>
  ({ id, status: "todo", fieldValues: {}, ...changes }) as SerializedTask;
const tasks = (count: number, prefix = "t") =>
  Array.from({ length: count }, (_, index) => task(`${prefix}${index}`));
const page = (changes: Partial<TaskFeedPage>): TaskFeedPage => ({
  tasks: [],
  removedTaskIds: [],
  cursor: "c1",
  hasMore: false,
  reset: false,
  ...changes,
});

let client: QueryClient;
/** Reads that wait for an answer, oldest first. */
let reads: { cursor: string; answer: (page: TaskFeedPage | Error) => Promise<void> }[];
let releases: (() => void)[];

const settle = () => vi.advanceTimersByTimeAsync(0);

/** What a screen that shows the project does. */
function open(project = PROJECT): () => void {
  const readPage = (cursor: string) =>
    new Promise<TaskFeedPage>((resolve, reject) => {
      reads.push({
        cursor,
        answer: async (result) => {
          if (result instanceof Error) reject(result);
          else resolve(result);
          await settle();
        },
      });
    });
  const observer = new QueryObserver(client, taskSyncOptions(client, ORG, project, readPage));
  const release = observer.subscribe(() => {});
  releases.push(release);
  return release;
}

async function openComplete(...held: SerializedTask[]): Promise<void> {
  open();
  await settle();
  await reads.shift()!.answer(page({ tasks: held }));
}

const set = () => client.getQueryData<TaskSet>(taskSetKey(ORG, PROJECT))!;
const ids = () => shownTasks(set()).map(({ id }) => id);

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
  reads = [];
  releases = [];
});

afterEach(() => {
  for (const release of releases) release();
  client.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("reading the feed", () => {
  it("is complete only after the last page", async () => {
    open();
    await settle();
    expect(reads[0].cursor).toBe("");
    await reads[0].answer(page({ tasks: tasks(2), hasMore: true }));
    expect(ids()).toEqual(["t0", "t1"]);
    expect(set().complete).toBe(false);

    expect(reads[1].cursor).toBe("c1");
    await reads[1].answer(page({ tasks: tasks(1, "u"), removedTaskIds: ["t0"], cursor: "c2" }));
    expect(ids()).toEqual(["t1", "u0"]);
    expect(set()).toMatchObject({ complete: true, cursor: "c2" });
  });

  it("copies the held tasks only when the pages double them", async () => {
    const write = vi.spyOn(client, "setQueryData");
    open();
    for (let index = 0; index < 64; index += 1) {
      await settle();
      await reads[index].answer(page({ tasks: tasks(1, `p${index}-`), hasMore: index < 63 }));
    }
    expect(ids()).toHaveLength(64);
    // One write to start with, then two for each of the 1, 2, 4 ... 64 and the last.
    expect(write.mock.calls.length).toBeLessThan(20);
  });

  it("goes on from the last kept page when the screen comes back", async () => {
    const close = open();
    await settle();
    await reads.shift()!.answer(page({ tasks: tasks(2), hasMore: true }));
    close();
    await reads.shift()!.answer(page({ tasks: tasks(5, "late"), cursor: "c9" }));
    expect(ids()).toEqual(["t0", "t1"]);

    open();
    await settle();
    expect(reads[0].cursor).toBe("c1");
  });

  it("loads again when only the tasks have left the cache", async () => {
    await openComplete(...tasks(1));
    releases.pop()!();
    client.removeQueries({ queryKey: taskSetKey(ORG, PROJECT), exact: true });
    open();
    await settle();
    expect(reads[0].cursor).toBe("");
  });

  it("starts over when the cursor lapsed", async () => {
    await openComplete(...tasks(3));
    requestTaskSync(client, ORG, PROJECT);
    await settle();
    await reads.shift()!.answer(page({ reset: true, cursor: "" }));
    expect(set().complete).toBe(false);
    expect(reads[0].cursor).toBe("");
    await reads.shift()!.answer(page({ tasks: tasks(1, "n"), cursor: "c5" }));
    expect(ids()).toEqual(["n0"]);
  });

  it.each([Code.PermissionDenied, Code.NotFound])(
    "forgets the tasks when the server says %s",
    async (code) => {
      await openComplete(...tasks(3));
      requestTaskSync(client, ORG, PROJECT);
      await settle();
      await reads.shift()!.answer(new ConnectError("closed", code));
      expect(ids()).toEqual([]);
      expect(set()).toMatchObject({ complete: false, cursor: "" });
    },
  );

  it("keeps the tasks when the network fails", async () => {
    await openComplete(...tasks(3));
    requestTaskSync(client, ORG, PROJECT);
    await settle();
    await reads.shift()!.answer(new ConnectError("offline", Code.Unavailable));
    expect(ids()).toHaveLength(3);
    expect(set().complete).toBe(true);
  });
});

describe("changes from elsewhere", () => {
  it("turns a burst of events into one read", async () => {
    await openComplete(...tasks(1));
    for (let index = 0; index < 5; index += 1) taskSetChanged(client, ORG, PROJECT);
    expect(reads).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(300);
    expect(reads).toHaveLength(1);
    expect(reads[0].cursor).toBe("c1");
    await reads.shift()!.answer(page({ cursor: "c2" }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(reads).toHaveLength(0);
  });

  it("reads once more when a change comes during a read", async () => {
    await openComplete(...tasks(1));
    requestTaskSync(client, ORG, PROJECT);
    await settle();
    requestTaskSync(client, ORG, PROJECT);
    requestTaskSync(client, ORG, PROJECT);
    await settle();
    expect(reads).toHaveLength(1);
    await reads.shift()!.answer(page({ cursor: "c2" }));
    expect(reads).toHaveLength(1);
    expect(reads[0].cursor).toBe("c2");
    await reads.shift()!.answer(page({ cursor: "c3" }));
    expect(reads).toHaveLength(0);
  });

  it("waits with a project no screen shows until it is opened again", async () => {
    const close = open();
    await settle();
    await reads.shift()!.answer(page({ tasks: tasks(1) }));
    close();
    taskSetChanged(client, ORG, PROJECT);
    await vi.advanceTimersByTimeAsync(1000);
    expect(reads).toHaveLength(0);
    open();
    await settle();
    expect(reads).toHaveLength(1);
  });

  it("asks nothing for a project that was never opened", async () => {
    taskSetChanged(client, ORG, "other");
    await vi.advanceTimersByTimeAsync(1000);
    expect(client.getQueryCache().getAll()).toEqual([]);
  });

  it("re-reads every open project of the organization after the stream was down", async () => {
    await openComplete(...tasks(1));
    open("second");
    await settle();
    await reads.shift()!.answer(page({}));
    allTaskSetsChanged(client, "another-org");
    await vi.advanceTimersByTimeAsync(300);
    expect(reads).toHaveLength(0);
    allTaskSetsChanged(client, ORG);
    await vi.advanceTimersByTimeAsync(300);
    expect(reads).toHaveLength(2);
  });

  it("shows a change of an open task on its page, and asks for one that is gone", async () => {
    const changed = ["task", ORG, "t0"];
    const newer = ["task", ORG, "t1"];
    const removed = ["task", ORG, "t2"];
    await openComplete(...tasks(3));
    client.setQueryData(changed, task("t0", { updatedAt: "2026-01-01" }));
    client.setQueryData(newer, task("t1", { updatedAt: "2026-01-03" }));
    client.setQueryData(removed, task("t2"));

    taskSetChanged(client, ORG, PROJECT);
    await vi.advanceTimersByTimeAsync(300);
    const brought = (id: string) => task(id, { status: "done", updatedAt: "2026-01-02" });
    await reads[0].answer(
      page({ tasks: [brought("t0"), brought("t1"), brought("t9")], removedTaskIds: ["t2"] }),
    );
    expect(client.getQueryData(changed)).toMatchObject({ status: "done" });
    expect(client.getQueryData(newer)).toMatchObject({ status: "todo" });
    expect(client.getQueryState(removed)?.isInvalidated).toBe(true);
    expect(client.getQueryData(["task", ORG, "t9"])).toBeUndefined();
  });

  it("forgets a project as soon as access is revoked", async () => {
    await openComplete(...tasks(3));
    dropTaskSet(client, ORG, PROJECT);
    expect(ids()).toEqual([]);
    expect(set().complete).toBe(false);
  });
});

describe("own edits", () => {
  const done = new Map([["t0", { status: "done" }]]);
  const status = () => shownTasks(set()).find(({ id }) => id === "t0")?.status;

  it("shows an edit through a delta and falls back when it is refused", async () => {
    await openComplete(...tasks(1));
    const refuse = editTaskSet(client, ORG, PROJECT, done);
    expect(status()).toBe("done");
    requestTaskSync(client, ORG, PROJECT);
    await settle();
    await reads.shift()!.answer(page({ tasks: [task("t0", { status: "review" })] }));
    expect(status()).toBe("done");
    refuse();
    expect(status()).toBe("review");
  });

  it("does not write an answer into the next session", async () => {
    await openComplete(...tasks(1));
    const accept = editTaskSet(client, ORG, PROJECT, done);
    resetSessionScope();
    client.clear();
    await openComplete(...tasks(1));
    accept([task("t0", { status: "done", updatedAt: "2026-12-01T10:00:00.000Z" })]);
    expect(status()).toBe("todo");
  });
});
