import {
  createSlice,
  createSelector,
  isPending,
  isRejected,
  type PayloadAction,
} from "@reduxjs/toolkit";
import type { RootState } from "@/app/store";
import { ViewVisibility } from "@uniffy/proto/projects/v1/projects_pb";
import type { Project, Task } from "../types/project";
import type { FieldDefinition } from "../types/fields";
import type { ViewCatalog, ViewConfig } from "../types/views";
import {
  changeTaskRows,
  closeRequest,
  dropProjectTasks,
  dropTask,
  heldTask,
  initialTaskRows,
  keepProjects,
  mergeTaskPages,
  openRequest,
  openTaskSet,
  patchServerRow,
  sendEdits,
  settleEdits,
  showEdit,
  takeServerRows,
  taskRecordKey,
  taskSetKey,
  type ProjectTaskSet,
  type TaskRowState,
  type TaskSetPages,
} from "@/features/projects/store/taskRows";
import { buildTaskHierarchyIndex } from "@/features/projects/utils/filterTasks";
import { isCompletedStatus, statusOptionsOf } from "@/features/projects/utils/statusSemantics";
import type { LoadingState, ErrorState } from "../types/ui";
import {
  fetchProjects,
  fetchProject,
  fetchOpenTasks,
  searchProjectTasks,
  fetchTask,
  createProject,
  updateProject,
  deleteProject,
  createTask,
  updateTask,
  moveTask,
  deleteTask,
  deleteTasks,
  createFieldThunk,
  updateFieldThunk,
  deleteFieldThunk,
  deleteStatusThunk,
  reorderFieldsThunk,
  createViewThunk,
  updateViewThunk,
  deleteViewThunk,
  fetchViewCatalog,
  bulkUpdateTasksThunk,
  fetchActivities,
} from "./projectsThunks";

/** Until the project list is known, a task may still belong to it; after, it was lost meanwhile. */
function mayHold(state: ProjectsState, projectId: string): boolean {
  return !state.projectsListed || Boolean(state.projects[projectId]);
}

/** Shared views first, each group in its stored order: the order the server lists them in. */
function sortViews(views: ViewConfig[]): ViewConfig[] {
  const rank = (view: ViewConfig) => (view.visibility === ViewVisibility.SHARED ? 0 : 1);
  return [...views].sort(
    (a, b) =>
      rank(a) - rank(b) || a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt),
  );
}

/** The order the server lists fields in: system fields first, then custom ones as arranged. */
function compareFields(a: FieldDefinition, b: FieldDefinition): number {
  return (
    Number(b.isSystem) - Number(a.isSystem) ||
    a.sortOrder - b.sortOrder ||
    a.createdAt.localeCompare(b.createdAt)
  );
}

/** Every task a write answers with: its own, the parent it completed, the next one of a series. */
function writtenRows(written: { task: Task; updatedParent?: Task; spawnedTask?: Task }): Task[] {
  return [written.task, written.updatedParent, written.spawnedTask].filter(
    (task) => task !== undefined,
  );
}

function replaceField(state: ProjectsState, field: FieldDefinition): void {
  const fields = state.projects[field.projectId]?.fieldDefinitions;
  const index = fields?.findIndex((held) => held.id === field.id) ?? -1;
  if (fields && index !== -1) fields[index] = field;
}

export interface ProjectsState extends TaskRowState {
  projects: Record<string, Project>;
  currentProjectId: string | null;
  /** The project list has loaded this session, so a project missing from it is one the user cannot open. */
  projectsListed: boolean;
  /** What views may filter, sort and group by; loaded once per session. */
  viewCatalog: ViewCatalog | null;
  viewCatalogLoading: boolean;
  loading: LoadingState;
  errors: ErrorState;
}

const initialState: ProjectsState = {
  ...initialTaskRows,
  projects: {},
  currentProjectId: null,
  projectsListed: false,
  viewCatalog: null,
  viewCatalogLoading: false,
  loading: {
    projects: false,
    creating: false,
    updating: null,
    deleting: null,
  },
  errors: {
    projects: null,
    general: null,
  },
};

export const projectsSlice = createSlice({
  name: "projects",
  initialState,
  reducers: {
    setCurrentProject: (state, action: PayloadAction<string | null>) => {
      state.currentProjectId = action.payload;
    },

    clearErrors: (state) => {
      state.errors = { projects: null, general: null };
    },

    /** The edit stays on the task until the update or move dispatched right after it is answered. */
    optimisticUpdateTask: (state, action: PayloadAction<Partial<Task> & { id: string }>) => {
      const { id, ...changes } = action.payload;
      const task = heldTask(state, id);
      if (!task) return;
      if (changes.status && changes.status !== task.status && !("completedAt" in changes)) {
        // Mirrors the server: completion follows the status semantic, and completedAt moves
        // only when the status crosses into or out of the completed stage.
        const options = statusOptionsOf(state.projects[task.projectId]?.fieldDefinitions);
        const nowDone = isCompletedStatus(options, changes.status);
        if (isCompletedStatus(options, task.status) !== nowDone) {
          changes.completedAt = nowDone ? new Date().toISOString() : null;
        }
      }
      return changeTaskRows(state, (rows) => showEdit(rows, id, changes));
    },

    /** Description persisted by the realtime session; no RPC follows. */
    applyLiveDescription: (state, action: PayloadAction<{ id: string; description: string }>) => {
      const { id, description } = action.payload;
      const task = heldTask(state, id);
      if (!task) return;
      const superseded = (state.liveDescriptionIds[taskRecordKey(id)] ??= []);
      if (!superseded.includes(task.description)) superseded.push(task.description);
      patchServerRow(state, id, { description });
    },

    /** The server's rollup after a worklog write. */
    applyTaskTimeSpent: (
      state,
      action: PayloadAction<{ id: string; timeSpentMinutes: number | null }>,
    ) => {
      const { id, timeSpentMinutes } = action.payload;
      patchServerRow(state, id, { timeSpentMinutes });
    },

    /** A project starts loading, from its stored copy when there is one. */
    taskSetOpened: (
      state,
      action: PayloadAction<{
        projectId: string;
        stored: { tasks: Task[]; cursor: string; complete: boolean } | null;
      }>,
    ) => {
      const { projectId, stored } = action.payload;
      return changeTaskRows(state, (rows) => openTaskSet(rows, projectId, stored));
    },

    taskPagesRequested: (state, action: PayloadAction<{ requestId: string }>) => {
      openRequest(state, action.payload.requestId);
    },

    taskPageReceived: (state, action: PayloadAction<{ projectId: string; received: number }>) => {
      const set = state.taskSets[taskSetKey(action.payload.projectId)];
      if (set) set.received = action.payload.received;
    },

    taskPagesMerged: (state, action: PayloadAction<TaskSetPages & { projectId: string }>) => {
      const { projectId, ...pages } = action.payload;
      return changeTaskRows(state, (rows) => mergeTaskPages(rows, projectId, pages));
    },

    taskSyncFailed: (state, action: PayloadAction<{ projectId: string; requestId: string }>) => {
      const { projectId, requestId } = action.payload;
      closeRequest(state, requestId);
      const set = state.taskSets[taskSetKey(projectId)];
      if (set) set.failed = true;
    },

    /** Access to the project ended. */
    projectTasksDropped: (state, action: PayloadAction<string>) => {
      dropProjectTasks(state, action.payload);
    },

    addFieldDefinition: (
      state,
      action: PayloadAction<{ projectId: string; field: FieldDefinition }>,
    ) => {
      const project = state.projects[action.payload.projectId];
      if (project) {
        project.fieldDefinitions.push(action.payload.field);
      }
    },

    removeFieldDefinition: (
      state,
      action: PayloadAction<{ projectId: string; fieldId: string }>,
    ) => {
      const project = state.projects[action.payload.projectId];
      if (project) {
        project.fieldDefinitions = project.fieldDefinitions.filter(
          (f) => f.id !== action.payload.fieldId,
        );
      }
    },

    updateFieldDefinition: (
      state,
      action: PayloadAction<{
        projectId: string;
        fieldId: string;
        changes: Partial<FieldDefinition>;
      }>,
    ) => {
      const project = state.projects[action.payload.projectId];
      if (project) {
        const idx = project.fieldDefinitions.findIndex((f) => f.id === action.payload.fieldId);
        if (idx !== -1) {
          project.fieldDefinitions[idx] = {
            ...project.fieldDefinitions[idx],
            ...action.payload.changes,
          };
        }
      }
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchProjects.pending, (state) => {
        state.loading.projects = true;
        state.errors.projects = null;
      })
      .addCase(fetchProjects.fulfilled, (state, action) => {
        state.loading.projects = false;
        state.projectsListed = true;
        state.projects = action.payload.reduce(
          (acc, project) => {
            acc[project.id] = project;
            return acc;
          },
          {} as Record<string, Project>,
        );
        keepProjects(state, (projectId) => Boolean(state.projects[projectId]));
        if (!state.currentProjectId || !state.projects[state.currentProjectId]) {
          state.currentProjectId = action.payload[0]?.id ?? null;
        }
      })
      .addCase(fetchProjects.rejected, (state, action) => {
        state.loading.projects = false;
        state.errors.projects =
          (action.payload as string) || action.error.message || "Failed to fetch projects";
      });

    builder.addCase(fetchProject.fulfilled, (state, action) => {
      if (action.payload) {
        state.projects[action.payload.id] = action.payload;
      }
    });

    builder
      .addCase(fetchTask.fulfilled, (state, action) => {
        const raced = closeRequest(state, action.meta.requestId);
        if (action.payload) takeServerRows(state, [action.payload], { raced });
      })
      .addCase(searchProjectTasks.fulfilled, (state, action) => {
        const raced = closeRequest(state, action.meta.requestId);
        if (mayHold(state, action.meta.arg.projectId)) {
          takeServerRows(state, action.payload, { raced });
        }
      })
      .addCase(fetchOpenTasks.fulfilled, (state, action) => {
        const raced = closeRequest(state, action.meta.requestId);
        if (mayHold(state, action.meta.arg)) takeServerRows(state, action.payload, { raced });
      });

    builder
      .addCase(createProject.pending, (state) => {
        state.loading.creating = true;
      })
      .addCase(createProject.fulfilled, (state, action) => {
        state.loading.creating = false;
        state.projects[action.payload.id] = action.payload;
        state.currentProjectId = action.payload.id;
      })
      .addCase(createProject.rejected, (state, action) => {
        state.loading.creating = false;
        state.errors.general =
          (action.payload as string) || action.error.message || "Failed to create project";
      });

    builder
      .addCase(updateProject.pending, (state, action) => {
        state.loading.updating = action.meta.arg.id;
      })
      .addCase(updateProject.fulfilled, (state, action) => {
        state.loading.updating = null;
        state.projects[action.payload.id] = action.payload;
      })
      .addCase(updateProject.rejected, (state, action) => {
        state.loading.updating = null;
        state.errors.general =
          (action.payload as string) || action.error.message || "Failed to update project";
      });

    builder
      .addCase(deleteProject.pending, (state, action) => {
        state.loading.deleting = action.meta.arg;
      })
      .addCase(deleteProject.fulfilled, (state, action) => {
        state.loading.deleting = null;
        delete state.projects[action.meta.arg];
        dropProjectTasks(state, action.meta.arg);
        if (state.currentProjectId === action.meta.arg) {
          const remaining = Object.keys(state.projects);
          state.currentProjectId = remaining.length > 0 ? remaining[0] : null;
        }
      })
      .addCase(deleteProject.rejected, (state, action) => {
        state.loading.deleting = null;
        state.errors.general =
          (action.payload as string) || action.error.message || "Failed to delete project";
      });

    builder
      .addCase(createTask.pending, (state) => {
        state.loading.creating = true;
      })
      .addCase(createTask.fulfilled, (state, action) => {
        state.loading.creating = false;
        const raced = closeRequest(state, action.meta.requestId);
        takeServerRows(state, writtenRows(action.payload), { raced });
      })
      .addCase(createTask.rejected, (state, action) => {
        state.loading.creating = false;
        state.errors.general =
          (action.payload as string) || action.error.message || "Failed to create task";
      });

    builder
      .addCase(updateTask.pending, (state, action) => {
        state.loading.updating = action.meta.arg.id;
        sendEdits(state, action.meta.arg.id, action.meta.requestId);
      })
      .addCase(updateTask.fulfilled, (state, action) => {
        const { id, description } = action.meta.arg;
        const next = changeTaskRows(state, (rows) => {
          const raced = closeRequest(rows, action.meta.requestId);
          settleEdits(rows, id, action.meta.requestId);
          takeServerRows(rows, writtenRows(action.payload), {
            raced,
            describedTaskId: description === undefined ? undefined : id,
          });
        });
        return { ...next, loading: { ...next.loading, updating: null } };
      })
      .addCase(updateTask.rejected, (state, action) => {
        state.loading.updating = null;
        state.errors.general =
          (action.payload as string) || action.error.message || "Failed to update task";
        settleEdits(state, action.meta.arg.id, action.meta.requestId);
      });

    builder
      .addCase(moveTask.pending, (state, action) => {
        sendEdits(state, action.meta.arg.id, action.meta.requestId);
      })
      .addCase(moveTask.fulfilled, (state, action) =>
        changeTaskRows(state, (rows) => {
          const raced = closeRequest(rows, action.meta.requestId);
          settleEdits(rows, action.meta.arg.id, action.meta.requestId);
          takeServerRows(rows, writtenRows(action.payload), { raced });
        }),
      )
      .addCase(moveTask.rejected, (state, action) => {
        state.errors.general =
          (action.payload as string) || action.error.message || "Failed to move task";
        settleEdits(state, action.meta.arg.id, action.meta.requestId);
      });

    builder
      .addCase(deleteTask.pending, (state, action) => {
        state.loading.deleting = action.meta.arg;
      })
      .addCase(deleteTask.fulfilled, (state, action) => {
        state.loading.deleting = null;
        dropTask(state, action.meta.arg);
      })
      .addCase(deleteTask.rejected, (state, action) => {
        state.loading.deleting = null;
        state.errors.general =
          (action.payload as string) || action.error.message || "Failed to delete task";
      });

    builder
      .addCase(deleteTasks.pending, (state) => {
        state.loading.deleting = "bulk";
      })
      .addCase(deleteTasks.fulfilled, (state, action) => {
        state.loading.deleting = null;
        for (const taskId of action.payload) dropTask(state, taskId);
      })
      .addCase(deleteTasks.rejected, (state, action) => {
        state.loading.deleting = null;
        state.errors.general =
          (action.payload as string) || action.error.message || "Failed to delete tasks";
      });

    builder.addCase(createFieldThunk.fulfilled, (state, action) => {
      const field = action.payload;
      const project = state.projects[field.projectId];
      if (project) {
        const idx = project.fieldDefinitions.findIndex((f) => f.id === field.id);
        if (idx !== -1) {
          project.fieldDefinitions[idx] = field;
        } else {
          project.fieldDefinitions.push(field);
        }
      }
    });

    builder
      .addCase(updateFieldThunk.fulfilled, (state, action) => {
        replaceField(state, action.payload);
      })
      .addCase(deleteStatusThunk.fulfilled, (state, action) => {
        replaceField(state, action.payload);
      });

    builder.addCase(reorderFieldsThunk.pending, (state, action) => {
      const { projectId, fieldIds } = action.meta.arg;
      const project = state.projects[projectId];
      if (!project) return;
      const position = new Map(fieldIds.map((id, index) => [id, index]));
      for (const field of project.fieldDefinitions) {
        field.sortOrder = position.get(field.id) ?? field.sortOrder;
      }
      project.fieldDefinitions.sort(compareFields);
    });
    builder.addCase(reorderFieldsThunk.fulfilled, (state, action) => {
      const project = state.projects[action.meta.arg.projectId];
      if (project) project.fieldDefinitions = action.payload;
    });

    builder.addCase(deleteFieldThunk.fulfilled, (state, action) => {
      const { projectId, fieldId } = action.payload;
      const project = state.projects[projectId];
      if (project) {
        project.fieldDefinitions = project.fieldDefinitions.filter((f) => f.id !== fieldId);
      }
    });

    builder.addCase(createViewThunk.fulfilled, (state, action) => {
      const view = action.payload;
      const project = state.projects[view.projectId];
      if (project) {
        project.views = sortViews([...project.views.filter((v) => v.id !== view.id), view]);
      }
    });

    builder.addCase(updateViewThunk.fulfilled, (state, action) => {
      const view = action.payload;
      const project = state.projects[view.projectId];
      if (project && project.views.some((v) => v.id === view.id)) {
        project.views = sortViews(project.views.map((v) => (v.id === view.id ? view : v)));
      }
    });

    builder
      .addCase(fetchViewCatalog.pending, (state) => {
        state.viewCatalogLoading = true;
      })
      .addCase(fetchViewCatalog.fulfilled, (state, action) => {
        state.viewCatalogLoading = false;
        state.viewCatalog = action.payload;
      })
      .addCase(fetchViewCatalog.rejected, (state) => {
        state.viewCatalogLoading = false;
      });

    builder.addCase(deleteViewThunk.fulfilled, (state, action) => {
      const { projectId, viewId } = action.payload;
      const project = state.projects[projectId];
      if (project) {
        project.views = project.views.filter((v) => v.id !== viewId);
        if (project.defaultViewId === viewId) {
          project.defaultViewId = "";
        }
      }
    });

    builder.addCase(bulkUpdateTasksThunk.fulfilled, (state, action) => {
      const raced = closeRequest(state, action.meta.requestId);
      takeServerRows(state, action.payload, { raced });
    });

    builder.addCase(fetchActivities.fulfilled, (state, action) => {
      state.activities[taskRecordKey(action.payload.taskId)] = action.payload.activities;
    });

    // Answers that carry task rows can cross each other and the project sync on the wire.
    const rowRequests = [
      fetchTask,
      fetchOpenTasks,
      searchProjectTasks,
      createTask,
      updateTask,
      moveTask,
      bulkUpdateTasksThunk,
    ] as const;
    builder
      .addMatcher(isPending(...rowRequests), (state, action) => {
        openRequest(state, action.meta.requestId);
      })
      .addMatcher(isRejected(...rowRequests), (state, action) => {
        closeRequest(state, action.meta.requestId);
      });
  },
});

export const {
  setCurrentProject,
  clearErrors,
  optimisticUpdateTask,
  applyLiveDescription,
  applyTaskTimeSpent,
  taskSetOpened,
  taskPagesRequested,
  taskPageReceived,
  taskPagesMerged,
  taskSyncFailed,
  projectTasksDropped,
  addFieldDefinition,
  removeFieldDefinition,
  updateFieldDefinition,
} = projectsSlice.actions;

const selectProjectsState = (state: RootState) => state.projects;

export const selectProjects = createSelector([selectProjectsState], (state) =>
  Object.values(state.projects),
);

export const selectProjectById = (id: string) =>
  createSelector([selectProjectsState], (state) => state.projects[id]);

export const selectCurrentProjectId = createSelector(
  [selectProjectsState],
  (state) => state.currentProjectId,
);

export const selectCurrentProject = createSelector(
  [selectProjectsState, selectCurrentProjectId],
  (state, currentId) => (currentId ? state.projects[currentId] : null),
);

export const selectTasksMap = (state: RootState) => state.projects.tasks;

/** Keyed on the task map alone, so loading flags and activity never rebuild every task list. */
export const selectAllTasks = createSelector([selectTasksMap], (tasks) => Object.values(tasks));

/** Live subtasks by parent id, each list in task number order. */
export const selectSubtasksByParent = createSelector([selectAllTasks], (tasks) => {
  const byParent = new Map<string, Task[]>();
  for (const task of tasks) {
    if (!task.parentId || task.deletedAt) continue;
    const siblings = byParent.get(task.parentId);
    if (siblings) siblings.push(task);
    else byParent.set(task.parentId, [task]);
  }
  for (const siblings of byParent.values()) siblings.sort((a, b) => a.number - b.number);
  return byParent;
});

export interface SubtaskProgress {
  total: number;
  completed: number;
}

/** Counted from the held tasks, so it holds only for a project whose set is complete. */
export const selectSubtaskProgress = createSelector([selectAllTasks], (tasks) => {
  const byParent = new Map<string, SubtaskProgress>();
  for (const task of tasks) {
    if (!task.parentId || task.deletedAt) continue;
    let progress = byParent.get(task.parentId);
    if (!progress) byParent.set(task.parentId, (progress = { total: 0, completed: 0 }));
    progress.total += 1;
    if (task.completedAt) progress.completed += 1;
  }
  return byParent;
});

/** The synced copy of a project; undefined until its first load begins. */
export const selectTaskSet =
  (projectId: string) =>
  (state: RootState): ProjectTaskSet | undefined =>
    state.projects.taskSets[taskSetKey(projectId)];

/** Whether every task of the project is held. Until then no count or empty state is final. */
export const selectTasksComplete =
  (projectId: string) =>
  (state: RootState): boolean =>
    selectTaskSet(projectId)(state)?.complete ?? false;

export const selectTaskById = (id: string) =>
  createSelector([selectProjectsState], (state) => heldTask(state, id));

export const selectSubtasksByParentId = (parentId: string) =>
  createSelector([selectAllTasks], (tasks) => tasks.filter((t) => t.parentId === parentId));

const selectProjectTasks = createSelector(
  [selectAllTasks, (_state: RootState, projectId: string) => projectId],
  (tasks, projectId) => tasks.filter((t) => t.projectId === projectId),
);

const selectProjectHierarchy = createSelector([selectProjectTasks], buildTaskHierarchyIndex);

/** Every reader of a project gets the same array, so what one derives from it holds for all. */
export const selectTasksForProject = (projectId: string) => (state: RootState) =>
  selectProjectTasks(state, projectId);

/** Built from the whole project, so ancestry stays right when a filter hides a parent. */
export const selectTaskHierarchy = (projectId: string) => (state: RootState) =>
  selectProjectHierarchy(state, projectId);

export const selectActivitiesForTask = (taskId: string) =>
  createSelector([selectProjectsState], (state) => state.activities[taskRecordKey(taskId)] ?? []);

export const selectViewCatalog = (state: RootState) => state.projects.viewCatalog;

export const selectProjectsLoading = (state: RootState) => state.projects.loading;

export const selectProjectsErrors = (state: RootState) => state.projects.errors;

export const projectsReducer = projectsSlice.reducer;
