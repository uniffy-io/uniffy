import type { SerializedTask } from "@features/projects/projectsSerializer";

export function todayIso(): string {
  const now = new Date();
  const month = `${now.getMonth() + 1}`.padStart(2, "0");
  const day = `${now.getDate()}`.padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

/**
 * Due dates are plain `YYYY-MM-DD`, which orders correctly as a string. Parsing
 * them into a `Date` would read them as UTC midnight and mark a task due today
 * as overdue for anyone east of Greenwich.
 */
export function isTaskOverdue(dueDate: string | null, completedAt?: string): boolean {
  if (!dueDate || completedAt) return false;
  return dueDate < todayIso();
}

/** Finds a task by "26", "#26" or its whole key, and by the start of each. */
export function hasNumber(task: Pick<SerializedTask, "number">, needle: string): boolean {
  const digits = /^(?:#|[\p{L}\d]+-)?(\d+)$/u.exec(needle)?.[1];
  return !!digits && String(task.number).startsWith(digits);
}

function matchesQuery(task: SerializedTask, needle: string): boolean {
  return (
    task.title.toLowerCase().includes(needle) ||
    task.description.toLowerCase().includes(needle) ||
    hasNumber(task, needle)
  );
}

/** The search box, on top of what the view shows. */
export function searchTasks(tasks: SerializedTask[], query: string): SerializedTask[] {
  const needle = query.trim().toLowerCase();
  return needle ? tasks.filter((task) => matchesQuery(task, needle)) : tasks;
}
