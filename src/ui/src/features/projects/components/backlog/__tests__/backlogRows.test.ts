import { describe, expect, it } from "vitest";
import {
  buildBacklogRows,
  type BacklogRow,
} from "@/features/projects/components/backlog/backlogRows";
import type { Sprint } from "@/features/projects/types";
import { makeTask } from "@/features/projects/utils/__tests__/taskFixtures";

const sprint = (id: string) => ({ id, name: id }) as Sprint;
const tasks = [
  makeTask({ id: "a", sprintId: "now" }),
  makeTask({ id: "b", sprintId: null }),
  makeTask({ id: "c", sprintId: "now" }),
  makeTask({ id: "d", sprintId: "past" }),
];

function rowsOf(input: Partial<Parameters<typeof buildBacklogRows>[0]> = {}) {
  return buildBacklogRows({
    openSprints: [sprint("now"), sprint("next")],
    closedSprints: [sprint("past")],
    showClosed: false,
    tasks,
    collapsedSprintIds: new Set(),
    ...input,
  });
}

const label = (row: BacklogRow) =>
  row.kind === "task" ? `${row.key}${row.isLast ? "." : ""}` : row.key;

describe("buildBacklogRows", () => {
  it("lists open sprints with their tasks, then the backlog", () => {
    expect(rowsOf().map(label)).toEqual([
      ...["sprint:now", "a", "c."],
      ...["sprint:next", "empty:next"],
      "closed_toggle",
      ...["backlog", "b."],
      "create_sprint",
    ]);
  });

  it("adds closed sprints on request", () => {
    const labels = rowsOf({ showClosed: true }).map(label);
    expect(labels.slice(5, 8)).toEqual(["closed_toggle", "sprint:past", "d."]);
  });

  it("hides the tasks of a collapsed sprint but still counts them", () => {
    const rows = rowsOf({ collapsedSprintIds: new Set(["now", "next"]) });
    expect(rows.slice(0, 3).map(label)).toEqual(["sprint:now", "sprint:next", "closed_toggle"]);
    expect(rows[0]).toMatchObject({ collapsed: true, tasks: [{ id: "a" }, { id: "c" }] });
  });
});
