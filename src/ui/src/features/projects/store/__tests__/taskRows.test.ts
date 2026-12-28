import { createNextState } from "@reduxjs/toolkit";
import { describe, expect, it } from "vitest";
import {
  changeTaskRows,
  closeRequest,
  dropProjectTasks,
  dropTask,
  initialTaskRows,
  mergeTaskPages,
  openRequest,
  openTaskSet,
  sendEdits,
  settleEdits,
  showEdit,
  takeServerRows,
  taskSetKey,
  type TaskRowState,
  type TaskSetPages,
} from "@/features/projects/store/taskRows";
import type { Task } from "@/features/projects/types/project";
import { makeTask } from "@/features/projects/utils/__tests__/taskFixtures";

const PROJECT = "proj-1";
const at = (second: number) => `2026-12-01T00:00:${String(second).padStart(2, "0")}.000Z`;
const row = (id: string, second: number, overrides: Partial<Task> = {}) =>
  makeTask({ id, updatedAt: at(second), ...overrides });

type Step = (state: TaskRowState) => void;

/**
 * Runs each step both ways a reducer can, over a draft and over plain copies. The frozen state
 * throws at a step that writes into something it shares.
 */
function run(steps: (Step | Step[])[], from = initialTaskRows): TaskRowState {
  return steps.flat().reduce((state, step) => {
    const next = createNextState(state, (draft) => void step(draft as TaskRowState));
    if (plainSteps.has(step)) {
      const copied = createNextState(state, (draft) => changeTaskRows(draft as TaskRowState, step));
      expect(copied).toEqual(next);
      return copied;
    }
    return next;
  }, from);
}
const plainSteps = new Set<Step>();
const plain = (step: Step) => {
  plainSteps.add(step);
  return step;
};

const hold =
  (...tasks: Task[]) =>
  (state: TaskRowState) =>
    takeServerRows(state, tasks);
const open = (stored: Parameters<typeof openTaskSet>[2] = null) =>
  plain((state) => openTaskSet(state, PROJECT, stored));
const request = (id: string) => (state: TaskRowState) => openRequest(state, id);
const answer = (requestId: string, pages: Partial<TaskSetPages>) =>
  plain((state) =>
    mergeTaskPages(state, PROJECT, {
      requestId,
      tasks: [],
      removedTaskIds: [],
      cursor: "next",
      complete: true,
      ...pages,
    }),
  );
const write = (requestId: string, task: Task) =>
  plain((state) => {
    const raced = closeRequest(state, requestId);
    settleEdits(state, task.id, requestId);
    takeServerRows(state, [task], { raced });
  });
const refuse = (requestId: string, taskId: string) => (state: TaskRowState) => {
  closeRequest(state, requestId);
  settleEdits(state, taskId, requestId);
};
const show = (taskId: string, changes: Partial<Task>) =>
  plain((state) => showEdit(state, taskId, changes));
const send = (requestId: string, taskId: string) => (state: TaskRowState) => {
  sendEdits(state, taskId, requestId);
  openRequest(state, requestId);
};
const edit = (requestId: string, taskId: string, changes: Partial<Task>) => [
  show(taskId, changes),
  send(requestId, taskId),
];

const set = (state: TaskRowState) => state.taskSets[taskSetKey(PROJECT)];
const ids = (state: TaskRowState) => Object.keys(state.tasks).sort();

describe("a project's task set", () => {
  it("adds and changes tasks, drops removed ones and moves the cursor with them", () => {
    const state = run([
      open(),
      request("p1"),
      answer("p1", { tasks: [row("a", 1), row("b", 1)], cursor: "c1", complete: false }),
      request("p2"),
      answer("p2", {
        tasks: [row("a", 2, { title: "Renamed" }), row("c", 2)],
        removedTaskIds: ["b", "never-held"],
        cursor: "c2",
      }),
    ]);
    expect(ids(state)).toEqual(["a", "c"]);
    expect(state.tasks.a.title).toBe("Renamed");
    expect(set(state)).toMatchObject({ cursor: "c2", complete: true });
  });

  it("is not complete before the last page", () => {
    const state = run([
      open(),
      request("p1"),
      answer("p1", { tasks: [row("a", 1)], cursor: "c1", complete: false }),
    ]);
    expect(set(state)).toMatchObject({ cursor: "c1", complete: false });
  });

  it("keeps the identity of a task that arrives unchanged", () => {
    const before = run([open(), request("p1"), answer("p1", { tasks: [row("a", 1)] })]);
    const after = run([request("p2"), answer("p2", { tasks: [row("a", 1)] })], before);
    expect(after.tasks).toBe(before.tasks);
  });

  it("forgets a task held from before that the finished load never named", () => {
    const loading = run([
      hold(row("deleted", 1), row("kept", 1)),
      open(),
      request("p1"),
      answer("p1", { tasks: [row("kept", 1)], complete: false }),
    ]);
    expect(ids(loading)).toEqual(["deleted", "kept"]);
    const done = run([request("p2"), answer("p2", { tasks: [row("new", 1)] })], loading);
    expect(ids(done)).toEqual(["kept", "new"]);
  });

  it("keeps a task created while the load ran", () => {
    const state = run([
      open(),
      request("p1"),
      hold(row("created", 2)),
      answer("p1", { tasks: [row("a", 1)] }),
    ]);
    expect(ids(state)).toEqual(["a", "created"]);
  });

  it("starts over without the tasks a lapsed cursor cannot vouch for", () => {
    const synced = run([
      open(),
      request("p1"),
      answer("p1", { tasks: [row("a", 1), row("b", 1)] }),
    ]);
    const state = run([open(), request("p2"), answer("p2", { tasks: [row("b", 1)] })], synced);
    expect(ids(state)).toEqual(["b"]);
  });

  it("takes a stored copy, but not over a newer read of the same task", () => {
    const state = run([
      hold(row("a", 5, { title: "Fresh" })),
      open({
        tasks: [row("a", 1, { title: "Stored" }), row("b", 1)],
        cursor: "c1",
        complete: true,
      }),
    ]);
    expect(state.tasks.a.title).toBe("Fresh");
    expect(ids(state)).toEqual(["a", "b"]);
    expect(set(state)).toMatchObject({ cursor: "c1", complete: true, received: 2 });
  });

  it("drops the tasks and the cursor of one project only", () => {
    const state = run([
      hold(row("a", 1), row("other", 1, { projectId: "proj-2" })),
      open(),
      (draft) => dropProjectTasks(draft, PROJECT),
    ]);
    expect(ids(state)).toEqual(["other"]);
    expect(set(state)).toBeUndefined();
  });

  it("ignores a page of a project dropped meanwhile", () => {
    const state = run([
      open(),
      request("p1"),
      (draft) => dropProjectTasks(draft, PROJECT),
      answer("p1", { tasks: [row("a", 1)] }),
    ]);
    expect(state).toEqual({ ...initialTaskRows, rowClock: expect.anything() });
  });
});

describe("edits on the wire", () => {
  const synced = run([
    open(),
    request("p0"),
    answer("p0", { tasks: [row("a", 1, { title: "Old", priority: "low" })] }),
  ]);

  it("keeps the edit on screen when a page brings the task without it", () => {
    const state = run(
      [
        edit("w1", "a", { title: "Mine" }),
        request("p1"),
        answer("p1", { tasks: [row("a", 2, { title: "Old", priority: "high" })] }),
      ],
      synced,
    );
    expect(state.tasks.a).toMatchObject({ title: "Mine", priority: "high" });
  });

  it("ends a refused edit on the value the server sent meanwhile", () => {
    const state = run(
      [
        edit("w1", "a", { title: "Mine" }),
        request("p1"),
        answer("p1", { tasks: [row("a", 2, { title: "Theirs" })] }),
        refuse("w1", "a"),
      ],
      synced,
    );
    expect(state.tasks.a.title).toBe("Theirs");
    expect(state.editedTasks).toEqual({});
  });

  it("settles two edits of one task apart", () => {
    let state = run(
      [edit("w1", "a", { title: "Mine" }), edit("w2", "a", { priority: "high" })],
      synced,
    );
    state = run([refuse("w1", "a")], state);
    expect(state.tasks.a).toMatchObject({ title: "Old", priority: "high" });
    state = run([write("w2", row("a", 3, { title: "Old", priority: "high" }))], state);
    expect(state.tasks.a).toMatchObject({ title: "Old", priority: "high" });
    expect(state.editedTasks).toEqual({});
  });

  it("keeps a list value of a later edit readable when an earlier one is answered", () => {
    const state = run(
      [
        edit("w1", "a", { title: "First" }),
        edit("w2", "a", { assigneeIds: ["mia"], fieldValues: { team: ["x"] } }),
        write("w1", row("a", 2, { title: "First" })),
      ],
      synced,
    );
    expect(state.tasks.a).toMatchObject({
      title: "First",
      assigneeIds: ["mia"],
      fieldValues: { team: ["x"] },
    });
  });

  it("merges custom fields instead of replacing them", () => {
    const state = run(
      [
        edit("w1", "a", { fieldValues: { points: 5 } }),
        request("p1"),
        answer("p1", { tasks: [row("a", 2, { fieldValues: { points: 1, area: "web" } })] }),
      ],
      synced,
    );
    expect(state.tasks.a.fieldValues).toEqual({ points: 5, area: "web" });
  });

  it("does not bring back a task that was removed while the edit was out", () => {
    const state = run(
      [
        edit("w1", "a", { title: "Mine" }),
        request("p1"),
        answer("p1", { removedTaskIds: ["a"] }),
        write("w1", row("a", 2, { title: "Mine" })),
      ],
      synced,
    );
    expect(ids(state)).toEqual([]);
    expect(state.editedTasks).toEqual({});
  });
});

describe("answers that cross on the wire", () => {
  const synced = run([open(), request("p0"), answer("p0", { tasks: [row("a", 1)] })]);

  it("keeps a confirmed write when a page read before it lands after it", () => {
    const state = run(
      [
        request("p1"),
        edit("w1", "a", { title: "Mine" }),
        write("w1", row("a", 3, { title: "Mine" })),
        answer("p1", { tasks: [row("a", 2, { title: "Before" })] }),
      ],
      synced,
    );
    expect(state.tasks.a.title).toBe("Mine");
  });

  it("keeps a newer page when the answer of an older read lands after it", () => {
    const state = run(
      [
        request("read"),
        request("p1"),
        answer("p1", { tasks: [row("a", 3, { title: "Newer" })] }),
        write("read", row("a", 2, { title: "Older" })),
      ],
      synced,
    );
    expect(state.tasks.a.title).toBe("Newer");
  });

  it("lets the page win a tie, since its cursor will not send the row again", () => {
    const state = run(
      [
        request("p1"),
        request("read"),
        write("read", row("a", 2, { tagIds: [] })),
        answer("p1", { tasks: [row("a", 2, { tagIds: ["tag"] })] }),
      ],
      synced,
    );
    expect(state.tasks.a.tagIds).toEqual(["tag"]);
  });

  it("keeps the page on a tie when the answer of another read lands after it", () => {
    const state = run(
      [
        request("read"),
        request("p1"),
        answer("p1", { tasks: [row("a", 2, { tagIds: ["tag"] })] }),
        write("read", row("a", 2, { tagIds: [] })),
      ],
      synced,
    );
    expect(state.tasks.a.tagIds).toEqual(["tag"]);
  });

  it("does not bring back a task deleted here from a page read before", () => {
    const state = run(
      [request("p1"), (draft) => dropTask(draft, "a"), answer("p1", { tasks: [row("a", 2)] })],
      synced,
    );
    expect(ids(state)).toEqual([]);
  });

  it("takes a row with an older update time when nothing crossed", () => {
    const state = run(
      [request("p1"), answer("p1", { tasks: [row("a", 0, { title: "Clock behind" })] })],
      synced,
    );
    expect(state.tasks.a.title).toBe("Clock behind");
  });

  it("remembers nothing once every request is answered", () => {
    const state = run(
      [request("p1"), request("read"), write("read", row("a", 2)), answer("p1", {})],
      synced,
    );
    expect(state.rowClock.sentAt).toEqual({});
    expect(state.rowClock.landedAt).toEqual({});
  });
});
