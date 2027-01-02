/**
 * Keeps the store's copy of a project equal to the server's: the stored copy first, then one feed
 * read page by page until nothing is left. One read per project runs at a time.
 */

import { createAsyncThunk } from "@reduxjs/toolkit";
import { Code, ConnectError } from "@connectrpc/connect";
import { ContentType } from "@uniffy/proto/common/v1/common_pb";
import type { AppDispatch, RootState } from "@/app/store";
import {
  onContentAccessChanged,
  type ContentAccessAction,
} from "@/features/notifications/contentAccessEmitter";
import { onContentChanged } from "@/features/notifications/contentChangedEmitter";
import { projectsApi, type TaskSyncPage } from "@/features/projects/api/projectsApi";
import {
  projectTasksDropped,
  selectTaskSet,
  taskPageReceived,
  taskPagesMerged,
  taskPagesRequested,
  taskSetOpened,
  taskSyncFailed,
} from "@/features/projects/store/projectsSlice";
import { fetchProjects } from "@/features/projects/store/projectsThunks";
import { isProjectOpen, registerOpenProject } from "@/features/projects/sync/openProjects";
import {
  dropStoredTasks,
  loadStoredTasks,
  storeTaskPage,
  type TaskCacheScope,
} from "@/features/projects/sync/taskCache";
import type { Task } from "@/features/projects/types/project";
import { bulkUpsertTags, tagToPlain, type SerializedTag } from "@/features/tags";
import { isDocumentVisible } from "@/shared/utils/documentVisibility";
import { nextTask } from "@/shared/utils/nextTask";

/** Events of one burst become one read. The spread keeps many open tabs from asking at once. */
const EVENT_DELAY_MS = 300;
const EVENT_SPREAD_MS = 300;
/** A tab that was away re-reads at most this often without an event to say it must. */
const FOCUS_INTERVAL_MS = 60_000;

interface SyncRun {
  /** A trigger came after the last request left, so that answer may not cover it. */
  again: boolean;
}

const runs = new Map<string, SyncRun>();

function taskScope(state: RootState, projectId: string): TaskCacheScope | null {
  const organizationId = state.auth.currentOrganizationId;
  const userId = state.auth.user?.id;
  return organizationId && userId ? { organizationId, userId, projectId } : null;
}

function runKey({ organizationId, userId, projectId }: TaskCacheScope): string {
  return `${organizationId}:${userId}:${projectId}`;
}

function endsAccess(error: unknown): boolean {
  const { code } = ConnectError.from(error);
  return code === Code.PermissionDenied || code === Code.NotFound;
}

/** Pages read but not shown yet. The last word on a task wins, whichever page it came with. */
class PageBuffer {
  private readonly changes = new Map<string, Task | null>();
  private readonly tags = new Map<string, SerializedTag>();
  rows = 0;

  add(page: TaskSyncPage, tags: readonly SerializedTag[]): void {
    for (const task of page.tasks) this.changes.set(task.id, task);
    for (const taskId of page.removedTaskIds) this.changes.set(taskId, null);
    for (const tag of tags) this.tags.set(tag.id, tag);
    this.rows += page.tasks.length;
  }

  take(): { tasks: Task[]; removedTaskIds: string[]; tags: SerializedTag[] } {
    const tasks: Task[] = [];
    const removedTaskIds: string[] = [];
    for (const [taskId, task] of this.changes) {
      if (task) tasks.push(task);
      else removedTaskIds.push(taskId);
    }
    const tags = [...this.tags.values()];
    this.changes.clear();
    this.tags.clear();
    this.rows = 0;
    return { tasks, removedTaskIds, tags };
  }
}

interface FeedReader {
  scope: TaskCacheScope;
  run: SyncRun;
  dispatch: AppDispatch;
  getState: () => RootState;
  signal: AbortSignal;
  /** Marks the pages of one merge as a request of their own. */
  nextRequestId: () => string;
}

/** Reads the feed to its end, or as far as the project stays open. False when a request failed. */
async function readFeed(reader: FeedReader): Promise<boolean> {
  const { scope, run, dispatch, getState, signal, nextRequestId } = reader;
  const { projectId, organizationId } = scope;
  const set = selectTaskSet(projectId)(getState());
  if (!set) return false;
  let { cursor, complete, received } = set;
  let shown = complete ? 0 : received;
  const buffer = new PageBuffer();
  let requestId = nextRequestId();
  dispatch(taskPagesRequested({ requestId }));

  const show = (isLast: boolean) => {
    const { tasks, removedTaskIds, tags } = buffer.take();
    if (tags.length > 0) dispatch(bulkUpsertTags(tags));
    dispatch(
      taskPagesMerged({ projectId, requestId, tasks, removedTaskIds, cursor, complete: isLast }),
    );
    shown += tasks.length;
  };

  for (;;) {
    run.again = false;
    let page: TaskSyncPage;
    try {
      page = await projectsApi.syncTasks(projectId, organizationId, cursor, signal);
      if (page.reset && !cursor) throw new Error("The task feed refused to start");
    } catch (error) {
      if (signal.aborted) return false;
      if (endsAccess(error)) {
        void dropStoredTasks(scope);
        dispatch(projectTasksDropped(projectId));
        dispatch(taskSetOpened({ projectId, stored: null }));
        // The list names what is still open and moves the page away from a project that is not.
        void dispatch(fetchProjects());
      } else if (buffer.rows > 0) {
        show(false);
      }
      dispatch(taskSyncFailed({ projectId, requestId }));
      return false;
    }
    if (signal.aborted) return false;

    if (page.reset) {
      void dropStoredTasks(scope);
      buffer.take();
      cursor = "";
      complete = false;
      received = 0;
      shown = 0;
      dispatch(taskSetOpened({ projectId, stored: null }));
      continue;
    }

    const isLast = !page.hasMore;
    const isFirst = cursor === "";
    const tags = page.protoTasks.flatMap((task) => task.tags.map(tagToPlain));
    cursor = page.cursor;
    complete ||= isLast;
    received += page.tasks.length;
    buffer.add(page, tags);
    void storeTaskPage(
      scope,
      { tasks: page.tasks, tags, removedTaskIds: page.removedTaskIds, cursor, complete },
      { replace: isFirst },
    );

    const stops = isLast || !isProjectOpen(projectId);
    // Every merge makes the open view work through the whole set again, so each one waits until
    // it doubles what is shown. That keeps the total work in step with the size of the project.
    if (stops || buffer.rows >= shown) {
      show(isLast);
      if (stops) return true;
      requestId = nextRequestId();
      dispatch(taskPagesRequested({ requestId }));
    }
    if (!isLast) dispatch(taskPageReceived({ projectId, received }));
  }
}

const syncTasks = createAsyncThunk<void, string, { state: RootState; dispatch: AppDispatch }>(
  "projects/syncTasks",
  async (projectId, { dispatch, getState, requestId, signal }) => {
    const scope = taskScope(getState(), projectId);
    const run = scope && runs.get(runKey(scope));
    if (!scope || !run) return;
    const end = () => {
      if (runs.get(runKey(scope)) === run) runs.delete(runKey(scope));
    };
    // The session ended: its successor must not wait for this read.
    signal.addEventListener("abort", end);
    try {
      if (!selectTaskSet(projectId)(getState())) {
        const stored = await loadStoredTasks(scope);
        await nextTask();
        if (signal.aborted) return;
        if (stored?.tags.length) dispatch(bulkUpsertTags(stored.tags));
        dispatch(
          taskSetOpened({
            projectId,
            stored: stored && {
              tasks: stored.tasks,
              cursor: stored.cursor,
              // A copy that holds nothing says nothing about today; the feed answers in a moment.
              complete: stored.complete && stored.tasks.length > 0,
            },
          }),
        );
      }
      let merges = 0;
      const reader: FeedReader = {
        scope,
        run,
        dispatch,
        getState,
        signal,
        nextRequestId: () => `${requestId}:${merges++}`,
      };
      while (run.again && !signal.aborted) {
        if (!(await readFeed(reader))) break;
      }
    } finally {
      end();
    }
  },
);

/** Reads the feed now, or once more after the read under way. */
export const requestTaskSync =
  (projectId: string) =>
  (dispatch: AppDispatch, getState: () => RootState): void => {
    const scope = taskScope(getState(), projectId);
    if (!scope) return;
    const running = runs.get(runKey(scope));
    if (running) {
      running.again = true;
      return;
    }
    runs.set(runKey(scope), { again: true });
    void dispatch(syncTasks(projectId));
  };

/** Keeps a project current while something shows it. Returns the release. */
export function watchProjectTasks(dispatch: AppDispatch, projectId: string): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let missedEvent = false;
  let lastSync = 0;

  const sync = () => {
    missedEvent = false;
    lastSync = Date.now();
    dispatch(requestTaskSync(projectId));
  };
  const syncSoon = () => {
    if (!isDocumentVisible()) {
      missedEvent = true;
      return;
    }
    timer ??= setTimeout(
      () => {
        timer = null;
        sync();
      },
      EVENT_DELAY_MS + Math.random() * EVENT_SPREAD_MS,
    );
  };
  const onReturn = () => {
    if (!isDocumentVisible()) return;
    if (missedEvent || Date.now() - lastSync >= FOCUS_INTERVAL_MS) sync();
  };

  const releases = [
    registerOpenProject(projectId, sync),
    // A change of access counts too: the next read tells whether the project is still open.
    onContentAccessChanged(({ contentType, contentId, action }) => {
      if (contentType !== ContentType.PROJECT || (contentId && contentId !== projectId)) return;
      if (action !== "views_changed") syncSoon();
    }),
    // Null follows a reconnect of the stream, which may have missed events.
    onContentChanged((change) => {
      if (change === null) syncSoon();
    }),
  ];
  window.addEventListener("focus", onReturn);
  document.addEventListener("visibilitychange", onReturn);
  sync();

  return () => {
    if (timer) clearTimeout(timer);
    window.removeEventListener("focus", onReturn);
    document.removeEventListener("visibilitychange", onReturn);
    for (const release of releases) release();
  };
}

/** A share of the project changed. Its tasks may have to go even when no page shows them. */
export const projectAccessChanged =
  (projectId: string, action: ContentAccessAction) =>
  (dispatch: AppDispatch, getState: () => RootState): void => {
    const scope = taskScope(getState(), projectId);
    if (!scope) return;
    if (action === "revoked") {
      dispatch(projectTasksDropped(projectId));
      void dropStoredTasks(scope);
    } else if (!isProjectOpen(projectId)) {
      // A read passes the server's gate or drops the tasks. Without any in memory, the stored
      // copy goes unasked: a closed project is not worth a load.
      if (selectTaskSet(projectId)(getState())) dispatch(requestTaskSync(projectId));
      else if (action === "access_mode_changed") void dropStoredTasks(scope);
    }
  };
