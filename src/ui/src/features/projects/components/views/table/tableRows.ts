import type { Task } from "@/features/projects/types";
import type { TaskGroup } from "@/features/projects/utils/groupTasks";

const MAX_SUBTASK_DEPTH = 5;

export interface TableTaskRow {
  kind: "task";
  /** Unique across groups: a task with two assignees shows once under each. */
  key: string;
  groupKey: string | null;
  task: Task;
  /** Zero for the view's own rows; expanded subtasks count up from one. */
  depth: number;
  expandable: boolean;
  expanded: boolean;
}

export interface TableGroupRow {
  kind: "group";
  key: string;
  group: TaskGroup;
  collapsed: boolean;
}

export type TableRowItem = TableTaskRow | TableGroupRow;

interface TableRowsInput {
  tasks: readonly Task[];
  groups: readonly TaskGroup[] | null;
  collapsedGroups: ReadonlySet<string>;
  /** Whether parents fold their subtasks under them; a flat table lists every task itself. */
  outline: boolean;
  expandedIds: ReadonlySet<string>;
  subtasksByParent: ReadonlyMap<string, readonly Task[]>;
}

/** The table body as one flat list, so any slice of it can be mounted on its own. */
export function buildTableRows({
  tasks,
  groups,
  collapsedGroups,
  outline,
  expandedIds,
  subtasksByParent,
}: TableRowsInput): TableRowItem[] {
  const rows: TableRowItem[] = [];

  const push = (task: Task, depth: number, parentKey: string, groupKey: string | null) => {
    const key = `${parentKey}/${task.id}`;
    const subtasks = subtasksByParent.get(task.id) ?? [];
    const expandable = outline && subtasks.length > 0 && depth < MAX_SUBTASK_DEPTH;
    const expanded = expandable && expandedIds.has(task.id);
    rows.push({ kind: "task", key, groupKey, task, depth, expandable, expanded });
    if (!expanded) return;
    for (const child of subtasks) push(child, depth + 1, key, groupKey);
  };

  if (!groups) {
    for (const task of tasks) push(task, 0, "", null);
    return rows;
  }
  for (const group of groups) {
    const collapsed = collapsedGroups.has(group.key);
    rows.push({ kind: "group", key: `group:${group.key}`, group, collapsed });
    if (collapsed) continue;
    for (const task of group.tasks) push(task, 0, group.key, group.key);
  }
  return rows;
}

export interface MountedRow {
  item: TableRowItem;
  index: number;
}

/** The rows of a window plus the ones that must stay mounted wherever the table scrolls. */
export function mountedRows(
  rows: readonly TableRowItem[],
  window: { start: number; end: number },
  pinnedTaskIds: readonly (string | null | undefined)[],
): MountedRow[] {
  const mounted: MountedRow[] = [];
  const pinned = new Set(pinnedTaskIds.filter(Boolean));
  if (pinned.size === 0) {
    for (let index = window.start; index < window.end; index += 1) {
      mounted.push({ item: rows[index], index });
    }
    return mounted;
  }
  rows.forEach((item, index) => {
    const inWindow = index >= window.start && index < window.end;
    if (inWindow || (item.kind === "task" && pinned.has(item.task.id))) {
      mounted.push({ item, index });
    }
  });
  return mounted;
}
