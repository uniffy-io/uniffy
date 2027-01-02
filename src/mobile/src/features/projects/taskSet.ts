import type { SerializedTask } from "@features/projects/projectsSerializer";

export type TaskChanges = ReadonlyMap<string, Partial<SerializedTask>>;

/** One project's tasks as `SyncProjectTasks` keeps them, with unanswered edits kept apart. */
export interface TaskSet {
  /** As the server last sent them. */
  rows: ReadonlyMap<string, SerializedTask>;
  /** Shown on top of the rows, so a row that arrives meanwhile does not undo them on screen. */
  edits: ReadonlyMap<string, TaskChanges>;
  /** Where the rows stand in the project's change feed; empty before the first page. */
  cursor: string;
  /** Every live task is held, so counts are real and an empty project is empty. */
  complete: boolean;
  /**
   * Tasks an edit's answer filled in since the last feed request left. The feed may bring an older
   * row for one of them.
   */
  answered: ReadonlySet<string>;
}

export interface TaskSetPages {
  tasks: readonly SerializedTask[];
  removedTaskIds: readonly string[];
  cursor: string;
  complete: boolean;
}

const NOTHING_ANSWERED: ReadonlySet<string> = new Set();

export const EMPTY_TASK_SET: TaskSet = {
  rows: new Map(),
  edits: new Map(),
  cursor: "",
  complete: false,
  answered: NOTHING_ANSWERED,
};

export function isNewer(a: SerializedTask, b: SerializedTask): boolean {
  return (a.updatedAt ?? "") > (b.updatedAt ?? "");
}

/** Call as a feed request leaves: answers from before it are part of what it returns. */
export function feedRequested(set: TaskSet): TaskSet {
  return set.answered.size === 0 ? set : { ...set, answered: NOTHING_ANSWERED };
}

/** Tasks and cursor move together, so an interrupted load goes on where the held tasks end. */
export function mergePages(set: TaskSet, pages: TaskSetPages): TaskSet {
  const { tasks, removedTaskIds, cursor, complete } = pages;
  if (tasks.length === 0 && removedTaskIds.length === 0) return { ...set, cursor, complete };
  const rows = new Map(set.rows);
  for (const task of tasks) {
    const held = set.answered.has(task.id) ? rows.get(task.id) : undefined;
    if (!held || !isNewer(held, task)) rows.set(task.id, task);
  }
  for (const taskId of removedTaskIds) rows.delete(taskId);
  return { ...set, rows, cursor, complete };
}

/** The held tasks no longer connect to the feed; what the person is changing stays on screen. */
export function restartFeed({ edits }: TaskSet): TaskSet {
  return { ...EMPTY_TASK_SET, edits };
}

export function showEdit(set: TaskSet, editId: string, changes: TaskChanges): TaskSet {
  return { ...set, edits: new Map(set.edits).set(editId, changes) };
}

/**
 * Takes an answered edit off the tasks. An accepted one brings the rows it wrote; a refused one
 * leaves whatever the server has.
 */
export function settleEdit(
  set: TaskSet,
  editId: string,
  written: readonly SerializedTask[] = [],
): TaskSet {
  // The set was loaded again since, perhaps for another person.
  if (!set.edits.has(editId)) return set;
  const edits = new Map(set.edits);
  edits.delete(editId);
  const current = written.filter((task) => {
    const held = set.rows.get(task.id);
    // A task that is not held was deleted meanwhile, or a page still to come has it.
    return held !== undefined && isNewer(task, held);
  });
  if (current.length === 0) return { ...set, edits };
  const rows = new Map(set.rows);
  for (const task of current) rows.set(task.id, task);
  const answered = new Set([...set.answered, ...current.map((task) => task.id)]);
  return { ...set, rows, edits, answered };
}

/** The tasks to show, in no particular order. */
export function shownTasks({ rows, edits }: Pick<TaskSet, "rows" | "edits">): SerializedTask[] {
  if (edits.size === 0) return [...rows.values()];
  const shown = new Map(rows);
  for (const changes of edits.values()) {
    for (const [taskId, change] of changes) {
      const task = shown.get(taskId);
      if (!task) continue;
      const fieldValues = { ...task.fieldValues, ...change.fieldValues };
      shown.set(taskId, { ...task, ...change, fieldValues });
    }
  }
  return [...shown.values()];
}
