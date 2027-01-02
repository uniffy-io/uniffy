/**
 * Keeps the phone's copy of a project equal to the server's. The copy lives in the query cache and
 * is only written in place, so an edit and a page of the feed never overwrite each other.
 */

import { hashKey, type QueryClient } from "@tanstack/react-query";
import { Code, ConnectError } from "@connectrpc/connect";
import { throwIfAborted } from "@core/api/throwIfAborted";
import { isCurrentSession, sessionGeneration } from "@core/auth/sessionScope";
import type { SerializedTask } from "@features/projects/projectsSerializer";
import {
  EMPTY_TASK_SET,
  feedRequested,
  isNewer,
  mergePages,
  restartFeed,
  settleEdit,
  showEdit,
  type TaskChanges,
  type TaskSet,
} from "@features/projects/taskSet";

/** Events of one burst become one read. The spread keeps many phones from asking at once. */
const EVENT_DELAY_MS = 300;
const EVENT_SPREAD_MS = 300;

export interface TaskFeedPage {
  tasks: SerializedTask[];
  removedTaskIds: string[];
  cursor: string;
  hasMore: boolean;
  /** The cursor no longer connects to the feed. The page is empty. */
  reset: boolean;
}

export function taskSetKey(organizationId: string | null, projectId: string | undefined) {
  return ["tasks", organizationId, projectId] as const;
}

/** The query that reads the feed. Its own result says nothing; the tasks go to `taskSetKey`. */
export function taskSyncKey(organizationId: string | null, projectId: string | undefined) {
  return [...taskSetKey(organizationId, projectId), "sync"] as const;
}

/** Projects that changed while their feed was being read, by the hash of their sync key. */
const changedMeanwhile = new Set<string>();
const pendingEvents = new Map<string, ReturnType<typeof setTimeout>>();

function updateTaskSet(
  client: QueryClient,
  organizationId: string,
  projectId: string,
  change: (set: TaskSet) => TaskSet,
): void {
  client.setQueryData<TaskSet>(taskSetKey(organizationId, projectId), (set) => set && change(set));
}

function endsAccess(error: unknown): boolean {
  const { code } = ConnectError.from(error);
  return code === Code.PermissionDenied || code === Code.NotFound;
}

/** Forgets a project's tasks. A screen that shows them asks the server whether it still may. */
export function dropTaskSet(client: QueryClient, organizationId: string, projectId: string): void {
  updateTaskSet(client, organizationId, projectId, () => EMPTY_TASK_SET);
  void client.invalidateQueries({ queryKey: ["project", organizationId, projectId] });
  void client.invalidateQueries({ queryKey: ["projects", organizationId] });
}

/** The page of a task has read it on its own. What the feed brings is as good as another answer. */
function showOnTaskPages(
  client: QueryClient,
  organizationId: string,
  changes: ReadonlyMap<string, SerializedTask | null>,
): void {
  const pages = client.getQueriesData<SerializedTask>({ queryKey: ["task", organizationId] });
  for (const [queryKey, held] of pages) {
    const task = held && changes.get(held.id);
    if (task === undefined) continue;
    if (!task) void client.invalidateQueries({ queryKey });
    else if (!isNewer(held, task)) client.setQueryData(queryKey, task);
  }
}

/** Reads the feed to its end. A read that is called off goes on later from the last page it kept. */
async function syncTaskSet(
  client: QueryClient,
  organizationId: string,
  projectId: string,
  readPage: (cursor: string) => Promise<TaskFeedPage>,
  signal: AbortSignal,
): Promise<string> {
  const setKey = taskSetKey(organizationId, projectId);
  const syncHash = hashKey(taskSyncKey(organizationId, projectId));
  const held = client.getQueryData<TaskSet>(setKey);
  if (!held) client.setQueryData<TaskSet>(setKey, EMPTY_TASK_SET);
  let { cursor, complete, rows } = held ?? EMPTY_TASK_SET;
  let merged = complete ? 0 : rows.size;
  let changes = new Map<string, SerializedTask | null>();

  const merge = () => {
    const tasks: SerializedTask[] = [];
    const removedTaskIds: string[] = [];
    for (const [taskId, task] of changes) {
      if (task) tasks.push(task);
      else removedTaskIds.push(taskId);
    }
    updateTaskSet(client, organizationId, projectId, (set) =>
      mergePages(set, { tasks, removedTaskIds, cursor, complete }),
    );
    showOnTaskPages(client, organizationId, changes);
    merged += tasks.length;
    changes = new Map();
    updateTaskSet(client, organizationId, projectId, feedRequested);
  };

  changedMeanwhile.delete(syncHash);
  updateTaskSet(client, organizationId, projectId, feedRequested);
  for (;;) {
    let page: TaskFeedPage;
    try {
      page = await readPage(cursor);
      if (page.reset && !cursor) throw new Error("The task feed refused to start");
    } catch (error) {
      if (!signal.aborted && endsAccess(error)) dropTaskSet(client, organizationId, projectId);
      throw error;
    }
    throwIfAborted(signal);

    if (page.reset) {
      cursor = "";
      complete = false;
      merged = 0;
      changes = new Map();
      updateTaskSet(client, organizationId, projectId, restartFeed);
      continue;
    }

    for (const task of page.tasks) changes.set(task.id, task);
    for (const taskId of page.removedTaskIds) changes.set(taskId, null);
    cursor = page.cursor;
    complete ||= !page.hasMore;
    // Each merge copies the held tasks, so pages wait until they double them. That keeps the total
    // work in step with the size of the project.
    if (!page.hasMore || changes.size >= merged) merge();
    if (!page.hasMore && !changedMeanwhile.delete(syncHash)) return cursor;
  }
}

/** The query a screen mounts to keep a project's tasks current while it is open. */
export function taskSyncOptions(
  client: QueryClient,
  organizationId: string | null,
  projectId: string | undefined,
  readPage: (cursor: string, signal: AbortSignal) => Promise<TaskFeedPage>,
) {
  return {
    queryKey: taskSyncKey(organizationId, projectId),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      syncTaskSet(
        client,
        organizationId!,
        projectId!,
        (cursor) => readPage(cursor, signal),
        signal,
      ),
    enabled: !!organizationId && !!projectId,
    // The tasks can leave the cache before the record of their last read does.
    refetchOnMount: () =>
      client.getQueryData(taskSetKey(organizationId, projectId)) ? true : ("always" as const),
  };
}

/** Reads the feed now, or once more after the read under way. A project nobody opened is left. */
export function requestTaskSync(
  client: QueryClient,
  organizationId: string | null,
  projectId: string,
): void {
  const queryKey = taskSyncKey(organizationId, projectId);
  if (client.getQueryState(queryKey)?.fetchStatus === "fetching") {
    changedMeanwhile.add(hashKey(queryKey));
  } else {
    void client.invalidateQueries({ queryKey, exact: true });
  }
}

/** Another session changed the project. */
export function taskSetChanged(
  client: QueryClient,
  organizationId: string,
  projectId: string,
): void {
  const queryKey = taskSyncKey(organizationId, projectId);
  const hash = hashKey(queryKey);
  if (pendingEvents.has(hash) || !client.getQueryState(queryKey)) return;
  const generation = sessionGeneration();
  pendingEvents.set(
    hash,
    setTimeout(
      () => {
        pendingEvents.delete(hash);
        if (isCurrentSession(generation)) requestTaskSync(client, organizationId, projectId);
      },
      EVENT_DELAY_MS + Math.random() * EVENT_SPREAD_MS,
    ),
  );
}

/** The event stream was down, so any project may have changed without a word. */
export function allTaskSetsChanged(client: QueryClient, organizationId: string): void {
  for (const { queryKey } of client
    .getQueryCache()
    .findAll({ queryKey: ["tasks", organizationId] })) {
    if (queryKey[3] === "sync") taskSetChanged(client, organizationId, String(queryKey[2]));
  }
}

let editCount = 0;

/**
 * Shows changes to tasks before the server has answered. Settle with the rows the server wrote, or
 * with none when it refused.
 */
export function editTaskSet(
  client: QueryClient,
  organizationId: string,
  projectId: string,
  changes: TaskChanges,
): (written?: readonly SerializedTask[]) => void {
  const editId = String((editCount += 1));
  updateTaskSet(client, organizationId, projectId, (set) => showEdit(set, editId, changes));
  return (written) =>
    updateTaskSet(client, organizationId, projectId, (set) => settleEdit(set, editId, written));
}
