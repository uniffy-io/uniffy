import { describe, expect, it } from "vitest";
import type { SerializedTask } from "@features/projects/projectsSerializer";
import {
  EMPTY_TASK_SET,
  feedRequested,
  mergePages,
  restartFeed,
  settleEdit,
  showEdit,
  shownTasks,
  type TaskSet,
  type TaskSetPages,
} from "@features/projects/taskSet";

const at = (second: number) => `2026-12-01T10:00:${String(second).padStart(2, "0")}.000Z`;

const task = (id: string, changes: Partial<SerializedTask> = {}) =>
  ({
    id,
    title: id,
    status: "todo",
    fieldValues: {},
    updatedAt: at(0),
    ...changes,
  }) as SerializedTask;

const pages = (changes: Partial<TaskSetPages>): TaskSetPages => ({
  tasks: [],
  removedTaskIds: [],
  cursor: "c1",
  complete: true,
  ...changes,
});

const holding = (...tasks: SerializedTask[]) => mergePages(EMPTY_TASK_SET, pages({ tasks }));
const edit = (set: TaskSet, changes: Partial<SerializedTask>, editId = "edit") =>
  showEdit(set, editId, new Map([["a", changes]]));
const shown = (set: TaskSet) => Object.fromEntries(shownTasks(set).map((row) => [row.id, row]));

describe("merging the feed", () => {
  it("takes the last word on a task and drops removed ones, with the cursor", () => {
    const set = mergePages(
      holding(task("a"), task("b")),
      pages({
        tasks: [task("a", { title: "new" }), task("c")],
        removedTaskIds: ["b"],
        cursor: "c2",
      }),
    );
    expect(Object.keys(shown(set)).sort()).toEqual(["a", "c"]);
    expect(shown(set).a.title).toBe("new");
    expect(set).toMatchObject({ cursor: "c2", complete: true });
  });

  it("keeps the rows as they are when a read brings nothing", () => {
    const before = holding(task("a"));
    const after = mergePages(before, pages({ cursor: "c2" }));
    expect(after.cursor).toBe("c2");
    expect(after.rows).toBe(before.rows);
  });

  it("starts over without the held tasks but with the open edit", () => {
    const set = restartFeed(edit(holding(task("a"), task("gone")), { title: "mine" }));
    expect(set).toMatchObject({ cursor: "", complete: false });
    expect(shownTasks(set)).toEqual([]);
    expect(shown(mergePages(set, pages({ tasks: [task("a")] }))).a.title).toBe("mine");
  });
});

describe("an edit on its way", () => {
  it("stays on screen when the feed brings the task meanwhile", () => {
    const set = mergePages(
      edit(holding(task("a")), { status: "done" }),
      pages({ tasks: [task("a", { title: "renamed", updatedAt: at(1) })] }),
    );
    expect(shown(set).a).toMatchObject({ status: "done", title: "renamed" });
  });

  it("ends on the server's value when it is refused", () => {
    const meanwhile = mergePages(
      edit(holding(task("a")), { status: "done" }),
      pages({ tasks: [task("a", { status: "review", updatedAt: at(1) })] }),
    );
    expect(shown(settleEdit(meanwhile, "edit")).a.status).toBe("review");
  });

  it("gives way to the rows the server wrote", () => {
    const set = settleEdit(edit(holding(task("a")), { status: "done" }), "edit", [
      task("a", { status: "done", completedAt: at(2), updatedAt: at(2) }),
    ]);
    expect(set.edits.size).toBe(0);
    expect(shown(set).a).toMatchObject({ status: "done", completedAt: at(2) });
  });

  it("does not undo a later edit of the same task when it settles", () => {
    const both = edit(edit(holding(task("a")), { status: "review" }), { status: "done" }, "later");
    const set = settleEdit(both, "edit", [task("a", { status: "review", updatedAt: at(1) })]);
    expect(shown(set).a.status).toBe("done");
  });

  it("changes one custom value and leaves the others", () => {
    const set = edit(holding(task("a", { fieldValues: { size: '"m"', team: '"x"' } })), {
      fieldValues: { size: '"l"' },
    });
    expect(shown(set).a.fieldValues).toEqual({ size: '"l"', team: '"x"' });
  });

  it("does not bring back a task that was deleted meanwhile", () => {
    const deleted = mergePages(
      edit(holding(task("a")), { status: "done" }),
      pages({ removedTaskIds: ["a"] }),
    );
    expect(shownTasks(deleted)).toEqual([]);
    const settled = settleEdit(deleted, "edit", [task("a", { updatedAt: at(3) })]);
    expect(shownTasks(settled)).toEqual([]);
  });
});

describe("an answer and a feed page that cross", () => {
  const answered = settleEdit(edit(holding(task("a")), { status: "done" }), "edit", [
    task("a", { status: "done", updatedAt: at(5) }),
  ]);

  it("keeps the answer over an older row that left the server before it", () => {
    const set = mergePages(answered, pages({ tasks: [task("a", { updatedAt: at(1) })] }));
    expect(shown(set).a.status).toBe("done");
  });

  it("takes every row of a request that left after the answer, whatever its time says", () => {
    const set = mergePages(
      feedRequested(answered),
      pages({ tasks: [task("a", { status: "review", updatedAt: at(4) })] }),
    );
    expect(shown(set).a.status).toBe("review");
  });
});
