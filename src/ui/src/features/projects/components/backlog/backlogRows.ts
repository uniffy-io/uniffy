import type { Sprint, Task } from "@/features/projects/types";

export type BacklogRow =
  | { kind: "sprint"; key: string; sprint: Sprint; tasks: Task[]; collapsed: boolean }
  | { kind: "closed_toggle"; key: string; count: number }
  | { kind: "backlog"; key: string; count: number }
  | { kind: "task"; key: string; task: Task; sprintId: string | null; isLast: boolean }
  | { kind: "empty"; key: string; sprintId: string | null }
  | { kind: "create_sprint"; key: string };

interface BacklogRowsInput {
  /** The active sprint, then the planned ones. */
  openSprints: readonly Sprint[];
  closedSprints: readonly Sprint[];
  showClosed: boolean;
  tasks: readonly Task[];
  collapsedSprintIds: ReadonlySet<string>;
}

const NO_TASKS: Task[] = [];

/** Tasks by the sprint they sit in; the null list is the backlog. */
export function tasksBySprint(tasks: readonly Task[]): Map<string | null, Task[]> {
  const bySprint = new Map<string | null, Task[]>();
  for (const task of tasks) {
    const list = bySprint.get(task.sprintId);
    if (list) list.push(task);
    else bySprint.set(task.sprintId, [task]);
  }
  return bySprint;
}

/** Every card of the backlog page as one flat list, so only the rows near the viewport mount. */
export function buildBacklogRows({
  openSprints,
  closedSprints,
  showClosed,
  tasks,
  collapsedSprintIds,
}: BacklogRowsInput): BacklogRow[] {
  const bySprint = tasksBySprint(tasks);
  const rows: BacklogRow[] = [];

  const pushTasks = (sprintId: string | null) => {
    const list = bySprint.get(sprintId) ?? NO_TASKS;
    if (list.length === 0) rows.push({ kind: "empty", key: `empty:${sprintId}`, sprintId });
    list.forEach((task, index) =>
      rows.push({
        kind: "task",
        key: task.id,
        task,
        sprintId,
        isLast: index === list.length - 1,
      }),
    );
  };
  const pushSprint = (sprint: Sprint) => {
    const collapsed = collapsedSprintIds.has(sprint.id);
    rows.push({
      kind: "sprint",
      key: `sprint:${sprint.id}`,
      sprint,
      tasks: bySprint.get(sprint.id) ?? NO_TASKS,
      collapsed,
    });
    if (!collapsed) pushTasks(sprint.id);
  };

  openSprints.forEach(pushSprint);
  if (closedSprints.length > 0) {
    rows.push({ kind: "closed_toggle", key: "closed_toggle", count: closedSprints.length });
    if (showClosed) closedSprints.forEach(pushSprint);
  }
  rows.push({ kind: "backlog", key: "backlog", count: bySprint.get(null)?.length ?? 0 });
  pushTasks(null);
  rows.push({ kind: "create_sprint", key: "create_sprint" });
  return rows;
}
