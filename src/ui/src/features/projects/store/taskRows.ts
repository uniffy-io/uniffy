/**
 * How server rows, edits still on the wire and a project's synced set meet in the task map.
 *
 * The map shows each task as the server last sent it with the person's unanswered edits on top. A
 * row that arrives in between changes what lies underneath, never the edit on screen.
 */

import { isDraft, original, type Draft } from "@reduxjs/toolkit";
import type { TaskActivity } from "@/features/projects/types/activity";
import type { Task } from "@/features/projects/types/project";

interface PendingEdit {
  /** The request that carries the edit; null until it leaves. */
  requestId: string | null;
  changes: Partial<Task>;
}

export interface EditedTask {
  /** The task without the edits: where a refused one falls back to. */
  server: Task;
  edits: PendingEdit[];
}

/** The copy of one project that `SyncProjectTasks` keeps current. */
export interface ProjectTaskSet {
  /** Where the held tasks stand in the project's change feed; empty before the first page. */
  cursor: string;
  /** Every live task is held, so counts are real and an empty project is empty. */
  complete: boolean;
  /** Tasks received so far, held back ones included. */
  received: number;
  /** The last read failed; the held tasks stay as they are. */
  failed: boolean;
  /**
   * Tasks that were held before the set started to load and that it has not delivered yet. The
   * feed does not name what was deleted before it began, so the ones left at the end are gone.
   */
  unconfirmed: Record<string, true>;
}

/** Tells which of two answers for one task is the older one when they cross on the wire. */
export interface RowClock {
  now: number;
  /** Time each open request left, by request id. */
  sentAt: Record<string, number>;
  /** Time a task last took a row or a removal, by `taskRecordKey`, kept only while requests are open. */
  landedAt: Record<string, number>;
}

export interface TaskRowState {
  tasks: Record<string, Task>;
  activities: Record<string, TaskActivity[]>;
  editedTasks: Record<string, EditedTask>;
  /** Tasks whose description a live editing session wrote; server rows keep the local text until a refetch. */
  liveDescriptionIds: Record<string, string[]>;
  taskSets: Record<string, ProjectTaskSet>;
  rowClock: RowClock;
}

/** Whether another answer landed for a task after the request behind this one left. */
type Raced = (taskId: string) => boolean;

interface RowOptions {
  raced?: Raced;
  /** Rows of the change feed, whose cursor covers them; other answers are single reads. */
  fromSync?: boolean;
  /** The task whose description this request set, so its answer replaces the live text. */
  describedTaskId?: string;
}

export const initialTaskRows: TaskRowState = {
  tasks: {},
  activities: {},
  editedTasks: {},
  liveDescriptionIds: {},
  taskSets: {},
  rowClock: { now: 0, sentAt: {}, landedAt: {} },
};

const SET_KEY_PREFIX = "project:";

/** Project ids can come from the URL; the prefix keeps every key off Object.prototype members. */
export function taskSetKey(projectId: string): string {
  return `${SET_KEY_PREFIX}${projectId}`;
}

/** Key of a task in the records beside the task map, prefixed for the same reason. */
export function taskRecordKey(taskId: string): string {
  return `task:${taskId}`;
}

/** The task, or nothing for an id that only names a member of Object.prototype. */
export function heldTask({ tasks }: Pick<TaskRowState, "tasks">, taskId: string): Task | undefined {
  return Object.hasOwn(tasks, taskId) ? tasks[taskId] : undefined;
}

function projectIdOfSetKey(key: string): string {
  return key.slice(SET_KEY_PREFIX.length);
}

/** The value behind a draft, as it was when the reducer began. */
function plain<T extends object>(value: T): T {
  return isDraft(value) ? (original(value as Draft<T>) ?? value) : value;
}

/** Walking a large project through a draft would wrap every task of it. */
function heldTasks({ tasks }: TaskRowState): Task[] {
  return Object.values(plain(tasks));
}

/**
 * Runs a change on plain copies of the maps instead of a draft, whose bookkeeping takes a second
 * for a project of 50,000 tasks and a tenth of one for a single row of it. The change may write to
 * the maps and to nothing in them. The reducer returns the result and leaves its draft alone.
 */
export function changeTaskRows<S extends TaskRowState>(
  state: S,
  change: (rows: TaskRowState) => void,
): S {
  const base = plain(state);
  const { rowClock } = base;
  const rows: TaskRowState = {
    // Shared until the first write, see writableTasks.
    tasks: Object.freeze(base.tasks) as Record<string, Task>,
    activities: { ...base.activities },
    editedTasks: { ...base.editedTasks },
    liveDescriptionIds: { ...base.liveDescriptionIds },
    taskSets: { ...base.taskSets },
    rowClock: {
      now: rowClock.now,
      sentAt: { ...rowClock.sentAt },
      landedAt: { ...rowClock.landedAt },
    },
  };
  change(rows);
  // Frozen rows in a frozen map, so the reducer does not walk all of them once more to freeze them.
  if (rows.tasks !== base.tasks) Object.freeze(rows.tasks);
  return { ...base, ...rows };
}

/**
 * The task map to write to. The one of the last state is frozen and gets copied here, so a change
 * that ends up writing nothing leaves the map as it is and no view works again. A draft is never
 * frozen and copies by itself.
 */
function writableTasks(state: TaskRowState): Record<string, Task> {
  if (Object.isFrozen(state.tasks)) state.tasks = { ...state.tasks };
  return state.tasks;
}

function putTask(state: TaskRowState, task: Task): void {
  // On copies, a frozen row keeps later changes from walking into it. On a draft it must stay
  // open: the row can hold values of the draft, which only an open object gets replaced in.
  writableTasks(state)[task.id] = isDraft(state) ? task : Object.freeze(task);
}

function hasOpenRequests(state: TaskRowState): boolean {
  return Object.keys(state.rowClock.sentAt).length > 0;
}

function markLanded(state: TaskRowState, taskId: string): void {
  state.rowClock.now += 1;
  state.rowClock.landedAt[taskRecordKey(taskId)] = state.rowClock.now;
}

export function openRequest(state: TaskRowState, requestId: string): void {
  state.rowClock.sentAt[requestId] = state.rowClock.now;
}

export function closeRequest(state: TaskRowState, requestId: string): Raced {
  const { sentAt, landedAt } = state.rowClock;
  const since = sentAt[requestId];
  delete sentAt[requestId];
  if (!hasOpenRequests(state)) state.rowClock.landedAt = {};
  return (taskId) => since !== undefined && (landedAt[taskRecordKey(taskId)] ?? 0) > since;
}

function withEdits(server: Task, edits: readonly PendingEdit[]): Task {
  let task = server;
  for (const { changes } of edits) {
    task = {
      ...task,
      ...changes,
      fieldValues: changes.fieldValues
        ? { ...task.fieldValues, ...changes.fieldValues }
        : task.fieldValues,
    };
  }
  return task;
}

function serverRow(state: TaskRowState, taskId: string): Task | undefined {
  return state.editedTasks[taskRecordKey(taskId)]?.server ?? heldTask(state, taskId);
}

/** Shows an edit before the server has answered it. */
export function showEdit(state: TaskRowState, taskId: string, changes: Partial<Task>): void {
  const task = heldTask(state, taskId);
  if (!task) return;
  const { server, edits } = state.editedTasks[taskRecordKey(taskId)] ?? { server: task, edits: [] };
  const edited: EditedTask = { server, edits: [...edits, { requestId: null, changes }] };
  state.editedTasks[taskRecordKey(taskId)] = edited;
  putTask(state, withEdits(server, edited.edits));
}

/** The request that just left carries every edit of the task shown so far and not sent yet. */
export function sendEdits(state: TaskRowState, taskId: string, requestId: string): void {
  for (const edit of state.editedTasks[taskRecordKey(taskId)]?.edits ?? [])
    edit.requestId ??= requestId;
}

/** Takes the edits of an answered request off the task, whether it was accepted or refused. */
export function settleEdits(state: TaskRowState, taskId: string, requestId: string): void {
  const edited = state.editedTasks[taskRecordKey(taskId)];
  if (!edited) return;
  const edits = edited.edits.filter((edit) => edit.requestId !== requestId);
  if (edits.length > 0) state.editedTasks[taskRecordKey(taskId)] = { ...edited, edits };
  else delete state.editedTasks[taskRecordKey(taskId)];
  putTask(state, withEdits(edited.server, edits));
}

/** A value the server confirmed outside a task row. */
export function patchServerRow(
  state: TaskRowState,
  taskId: string,
  changes: Partial<Pick<Task, "description" | "timeSpentMinutes">>,
): void {
  const edited = state.editedTasks[taskRecordKey(taskId)];
  if (edited) {
    Object.assign(edited.server, changes);
    putTask(state, withEdits(edited.server, edited.edits));
    return;
  }
  const task = heldTask(state, taskId);
  if (task) putTask(state, { ...task, ...changes });
}

/**
 * Two answers crossed on the wire, so the update time decides. On a tie the feed wins: its cursor
 * moves past the row and would never send it again. A task that is gone stays gone.
 */
function isNewer(row: Task, held: Task | undefined, fromSync: boolean): boolean {
  if (!held) return false;
  return fromSync ? row.updatedAt >= held.updatedAt : row.updatedAt > held.updatedAt;
}

/**
 * A live editing session owns the description until the server render lands, so a
 * server row from an unrelated write must not roll the text back in the meantime.
 */
function withLiveDescription(
  state: TaskRowState,
  row: Task,
  held: Task | undefined,
  described: boolean,
): Task {
  const superseded = state.liveDescriptionIds[taskRecordKey(row.id)];
  if (!superseded) return row;
  if (
    !described &&
    held &&
    superseded.includes(row.description) &&
    held.description !== row.description
  ) {
    return { ...row, description: held.description };
  }
  delete state.liveDescriptionIds[taskRecordKey(row.id)];
  return row;
}

/** Every own edit comes back through the feed; an equal row must not make the views work again. */
function sameRow(a: Task, b: Task): boolean {
  return a.updatedAt === b.updatedAt && JSON.stringify(a) === JSON.stringify(b);
}

export function takeServerRows(
  state: TaskRowState,
  rows: readonly Task[],
  { raced, fromSync = false, describedTaskId }: RowOptions = {},
): void {
  const contended = hasOpenRequests(state);
  let projectId: string | null = null;
  let set: ProjectTaskSet | undefined;
  for (const row of rows) {
    const edited = state.editedTasks[taskRecordKey(row.id)];
    const held = edited?.server ?? heldTask(state, row.id);
    if (raced?.(row.id) && !isNewer(row, held, fromSync)) continue;
    if (contended) markLanded(state, row.id);
    if (row.projectId !== projectId) {
      projectId = row.projectId;
      set = state.taskSets[taskSetKey(projectId)];
    }
    if (set) delete set.unconfirmed[row.id];

    const next = withLiveDescription(state, row, held, row.id === describedTaskId);
    if (held && sameRow(held, next)) continue;
    if (edited) state.editedTasks[taskRecordKey(row.id)] = { ...edited, server: next };
    putTask(state, edited ? withEdits(next, edited.edits) : next);
  }
}

export function dropTask(state: TaskRowState, taskId: string): void {
  if (hasOpenRequests(state)) markLanded(state, taskId);
  if (heldTask(state, taskId)) delete writableTasks(state)[taskId];
  delete state.activities[taskRecordKey(taskId)];
  delete state.editedTasks[taskRecordKey(taskId)];
  delete state.liveDescriptionIds[taskRecordKey(taskId)];
}

/** Starts a set from a stored copy, or from nothing: the first load, or a cursor that lapsed. */
export function openTaskSet(
  state: TaskRowState,
  projectId: string,
  stored: { tasks: readonly Task[]; cursor: string; complete: boolean } | null,
): void {
  const unconfirmed: Record<string, true> = {};
  for (const task of heldTasks(state)) {
    if (task.projectId === projectId) unconfirmed[task.id] = true;
  }
  state.taskSets[taskSetKey(projectId)] = {
    cursor: stored?.cursor ?? "",
    complete: stored?.complete ?? false,
    received: stored?.tasks.length ?? 0,
    failed: false,
    unconfirmed,
  };
  if (stored) {
    // A task read during this visit can be newer than its stored copy.
    const wasHeld: Raced = (taskId) => serverRow(state, taskId) !== undefined;
    takeServerRows(state, stored.tasks, { raced: wasHeld, fromSync: true });
  }
}

export interface TaskSetPages {
  requestId: string;
  tasks: readonly Task[];
  removedTaskIds: readonly string[];
  cursor: string;
  /** The feed has nothing left to send. */
  complete: boolean;
}

/** Tasks and cursor move together, so an interrupted load goes on where the held tasks end. */
export function mergeTaskPages(
  state: TaskRowState,
  projectId: string,
  { requestId, tasks, removedTaskIds, cursor, complete }: TaskSetPages,
): void {
  const raced = closeRequest(state, requestId);
  const key = taskSetKey(projectId);
  const held = state.taskSets[key];
  // Access ended or the project went while the pages were on their way.
  if (!held) return;
  const set = { ...held, unconfirmed: { ...held.unconfirmed }, cursor, failed: false };
  state.taskSets[key] = set;
  takeServerRows(state, tasks, { raced, fromSync: true });
  for (const taskId of removedTaskIds) dropTask(state, taskId);
  if (!complete) return;
  for (const taskId of Object.keys(set.unconfirmed)) dropTask(state, taskId);
  set.unconfirmed = {};
  set.complete = true;
}

export function dropProjectTasks(state: TaskRowState, projectId: string): void {
  for (const task of heldTasks(state)) {
    if (task.projectId === projectId) dropTask(state, task.id);
  }
  delete state.taskSets[taskSetKey(projectId)];
}

/** Forgets the tasks of every project the person can no longer open. */
export function keepProjects(state: TaskRowState, isOpen: (projectId: string) => boolean): void {
  for (const task of heldTasks(state)) {
    if (!isOpen(task.projectId)) dropTask(state, task.id);
  }
  for (const key of Object.keys(state.taskSets)) {
    if (!isOpen(projectIdOfSetKey(key))) delete state.taskSets[key];
  }
}
