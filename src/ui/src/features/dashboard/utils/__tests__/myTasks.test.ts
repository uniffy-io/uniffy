import { describe, expect, it } from "vitest";
import { splitDueGroups } from "@/features/dashboard/utils/myTasks";
import type { MetricTask } from "@/features/dashboard/types";

const TODAY = "2026-09-17";

function row(taskId: string, dueDate = ""): MetricTask {
  return {
    taskId,
    projectId: "project",
    number: 1,
    title: taskId,
    dueDate,
    assigneeIds: [],
    status: "",
    priority: "",
    taskType: "task",
    updatedAt: "2026-09-16T10:00:00.000Z",
    completedAt: null,
  };
}

function ids(rows: MetricTask[]): string[] {
  return rows.map((item) => item.taskId);
}

describe("splitDueGroups", () => {
  it("splits rows by calendar day and keeps the server order inside each group", () => {
    const groups = splitDueGroups(
      [
        row("late", "2026-09-12"),
        row("later", "2026-09-16"),
        row("today", TODAY),
        row("soon", "2026-09-20"),
        row("undated"),
      ],
      TODAY,
    );

    expect(ids(groups.overdue)).toEqual(["late", "later"]);
    expect(ids(groups.dueToday)).toEqual(["today"]);
    expect(ids(groups.upcoming)).toEqual(["soon", "undated"]);
  });

  it("returns empty groups for no rows", () => {
    expect(splitDueGroups([], TODAY)).toEqual({ overdue: [], dueToday: [], upcoming: [] });
  });
});
