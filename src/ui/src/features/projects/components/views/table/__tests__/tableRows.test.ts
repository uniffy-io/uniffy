import { describe, expect, it } from "vitest";
import {
  buildTableRows,
  mountedRows,
  type TableRowItem,
} from "@/features/projects/components/views/table/tableRows";
import type { TaskGroup } from "@/features/projects/utils/groupTasks";
import { makeTask } from "@/features/projects/utils/__tests__/taskFixtures";

const epic = makeTask({ id: "epic", subtaskTotal: 2 });
const story = makeTask({ id: "story", parentId: "epic", subtaskTotal: 1 });
const step = makeTask({ id: "step", parentId: "story" });
const bug = makeTask({ id: "bug", parentId: "epic" });
const chore = makeTask({ id: "chore" });
const subtasksByParent = new Map([
  ["epic", [story, bug]],
  ["story", [step]],
]);

function group(key: string, tasks = [epic, chore]): TaskGroup {
  return { key, label: key, value: { kind: "id", id: key }, display: "plain", tasks };
}

function rowsOf(input: Partial<Parameters<typeof buildTableRows>[0]> = {}) {
  return buildTableRows({
    tasks: [epic, chore],
    groups: null,
    collapsedGroups: new Set(),
    outline: true,
    expandedIds: new Set(),
    subtasksByParent,
    ...input,
  });
}

const label = (row: TableRowItem) =>
  row.kind === "group" ? `# ${row.group.key}` : `${"-".repeat(row.depth)}${row.task.id}`;

describe("buildTableRows", () => {
  it("lists subtasks under the parents that are open, at their depth", () => {
    expect(rowsOf().map(label)).toEqual(["epic", "chore"]);
    expect(rowsOf({ expandedIds: new Set(["epic", "story"]) }).map(label)).toEqual([
      "epic",
      "-story",
      "--step",
      "-bug",
      "chore",
    ]);
  });

  it("offers no expansion in a flat table, where every task has its own row", () => {
    const rows = rowsOf({ outline: false, expandedIds: new Set(["epic"]) });
    expect(rows.map(label)).toEqual(["epic", "chore"]);
    expect(rows.every((row) => row.kind === "task" && !row.expandable)).toBe(true);
  });

  it("gives a task shown in two groups two keys and drops the rows of a closed group", () => {
    const rows = rowsOf({
      groups: [group("amy"), group("zoe"), group("pat")],
      collapsedGroups: new Set(["pat"]),
      expandedIds: new Set(["epic"]),
    });
    expect(rows.map(label)).toEqual([
      ...["# amy", "epic", "-story", "-bug", "chore"],
      ...["# zoe", "epic", "-story", "-bug", "chore"],
      "# pat",
    ]);
    expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
  });

  it("stops at a parent cycle", () => {
    const loop = makeTask({ id: "loop", parentId: "loop", subtaskTotal: 1 });
    const rows = rowsOf({
      tasks: [loop],
      expandedIds: new Set(["loop"]),
      subtasksByParent: new Map([["loop", [loop]]]),
    });
    expect(rows).toHaveLength(6);
  });
});

describe("mountedRows", () => {
  const rows = rowsOf({ tasks: Array.from({ length: 50 }, (_, n) => makeTask({ id: `t${n}` })) });
  const indexes = (window: { start: number; end: number }, pinned: (string | null)[] = []) =>
    mountedRows(rows, window, pinned).map((row) => row.index);

  it("mounts the window", () => {
    expect(indexes({ start: 10, end: 13 })).toEqual([10, 11, 12]);
  });

  it("keeps an edited or dragged row that scrolled away, once and in row order", () => {
    expect(indexes({ start: 10, end: 13 }, ["t40", null, "t2", "t11"])).toEqual([
      2, 10, 11, 12, 40,
    ]);
  });
});
