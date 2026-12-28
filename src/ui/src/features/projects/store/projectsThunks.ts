import { createAsyncThunk } from "@reduxjs/toolkit";
import type { AppDispatch, RootState } from "@/app/store";
import { projectsApi } from "../api/projectsApi";
import type {
  Project,
  Task,
  CreateProjectRequest,
  UpdateProjectRequest,
  CreateTaskRequest,
  UpdateTaskRequest,
  MoveTaskRequest,
} from "../types/project";
import type { FieldDefinition } from "../types/fields";
import type { ViewCatalog, ViewConfig, ViewDefinition } from "../types/views";
import type { TaskActivity } from "../types/activity";
import type {
  Project as ProtoProject,
  Task as ProtoTask,
  ViewVisibility,
} from "@uniffy/proto/projects/v1/projects_pb";
import { toast } from "sonner";
import { TaskExportFormat } from "@uniffy/proto/projects/v1/projects_pb";
import { bulkUpsertTags, tagToPlain } from "@/features/tags";
import { syncOpenProject } from "@/features/projects/sync/openProjects";
import { dropStoredTasks, keepStoredProjects } from "@/features/projects/sync/taskCache";
import { selectActiveDefinition } from "./viewSelectors";
import {
  buildExportFilename,
  exportNarrowingFromDefinition,
  type ExportScope,
} from "../utils/exportTasks";
import { downloadBlob } from "@/shared/utils/download";
import { formatFileSize } from "@/shared/utils/dateFormatting";
import { getBrowserTimeZone } from "@/shared/utils/timezone";

const hydrateProjectTags = (dispatch: AppDispatch, protos: (ProtoProject | undefined)[]): void => {
  const tags = protos
    .filter((p): p is ProtoProject => Boolean(p))
    .flatMap((p) => p.tags.map(tagToPlain));
  if (tags.length) {
    dispatch(bulkUpsertTags(tags));
  }
};

const hydrateTaskTags = (dispatch: AppDispatch, protos: (ProtoTask | undefined)[]): void => {
  const tags = protos
    .filter((p): p is ProtoTask => Boolean(p))
    .flatMap((p) => p.tags.map(tagToPlain));
  if (tags.length) {
    dispatch(bulkUpsertTags(tags));
  }
};

export const fetchProjects = createAsyncThunk<
  Project[],
  void,
  { dispatch: AppDispatch; rejectValue: string }
>("projects/fetchProjects", async (_, { getState, dispatch, rejectWithValue }) => {
  try {
    const state = getState() as RootState;
    const orgId = state.auth.currentOrganizationId;
    if (!orgId) return rejectWithValue("No organization selected");

    const response = await projectsApi.listProjects(orgId);
    hydrateProjectTags(dispatch, response.protoProjects);
    const userId = state.auth.user?.id;
    if (userId) {
      // A project missing from the list was deleted or taken away, and its stored tasks go too.
      void keepStoredProjects(
        { organizationId: orgId, userId },
        response.projects.map((project) => project.id),
      );
    }
    return response.projects;
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to fetch projects");
  }
});

export const fetchProject = createAsyncThunk<
  Project | null,
  string,
  { dispatch: AppDispatch; rejectValue: string }
>("projects/fetchProject", async (projectId, { getState, dispatch, rejectWithValue }) => {
  try {
    const state = getState() as RootState;
    const orgId = state.auth.currentOrganizationId;
    if (!orgId) return rejectWithValue("No organization selected");

    const response = await projectsApi.getProject(projectId, orgId);
    hydrateProjectTags(dispatch, [response.protoProject ?? undefined]);
    return response.project;
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to fetch project");
  }
});

export const fetchTask = createAsyncThunk<
  Task | null,
  string,
  { state: RootState; dispatch: AppDispatch; rejectValue: string }
>("projects/fetchTask", async (taskId, { getState, dispatch, rejectWithValue }) => {
  const orgId = getState().auth.currentOrganizationId;
  if (!orgId) return rejectWithValue("No organization selected");
  try {
    const response = await projectsApi.getTask(taskId, orgId);
    if (getState().auth.currentOrganizationId !== orgId)
      return rejectWithValue("Organization changed");
    hydrateTaskTags(dispatch, [response.protoTask ?? undefined]);
    return response.task;
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to fetch task");
  }
});

const OPEN_TASK_ROWS = 200;

/** The oldest open tasks of a project that is not kept in sync here, one bounded page. */
export const fetchOpenTasks = createAsyncThunk<
  Task[],
  string,
  { dispatch: AppDispatch; rejectValue: string }
>("projects/fetchOpenTasks", async (projectId, { getState, dispatch, rejectWithValue, signal }) => {
  try {
    const orgId = (getState() as RootState).auth.currentOrganizationId;
    if (!orgId) return rejectWithValue("No organization selected");
    const response = await projectsApi.listOpenTasks(projectId, orgId, {
      limit: OPEN_TASK_ROWS,
      signal,
    });
    hydrateTaskTags(dispatch, response.protoTasks);
    return response.tasks;
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to fetch tasks");
  }
});

/**
 * Server matches for a task picker query, merged into the store, so a project that is still
 * loading already finds every task.
 */
export const searchProjectTasks = createAsyncThunk<
  Task[],
  { projectId: string; query: string; limit?: number },
  { dispatch: AppDispatch; rejectValue: string }
>(
  "projects/searchProjectTasks",
  async ({ projectId, query, limit = 20 }, { getState, dispatch, rejectWithValue, signal }) => {
    try {
      const orgId = (getState() as RootState).auth.currentOrganizationId;
      if (!orgId) return rejectWithValue("No organization selected");
      const response = await projectsApi.searchTasks(projectId, orgId, query, { limit, signal });
      hydrateTaskTags(dispatch, response.protoTasks);
      return response.tasks;
    } catch (error) {
      return rejectWithValue(error instanceof Error ? error.message : "Failed to search tasks");
    }
  },
);

/**
 * Stream an export from the server and save it. "view" narrows one project to the active view's
 * filter, sort and layout; "project" exports every task of each project.
 */
export const exportProjectTasks = createAsyncThunk<
  void,
  { projectIds: string[]; scope: ExportScope; includeBundle: boolean },
  { rejectValue: string }
>(
  "projects/exportProjectTasks",
  async ({ projectIds, scope, includeBundle }, { getState, rejectWithValue, signal }) => {
    const state = getState() as RootState;
    const orgId = state.auth.currentOrganizationId;
    if (!orgId) return rejectWithValue("No organization selected");
    const narrowing =
      scope === "view" && projectIds.length === 1
        ? exportNarrowingFromDefinition(selectActiveDefinition(projectIds[0])(state))
        : {};
    const filename = buildExportFilename({
      orgSlug: state.auth.currentOrganizationSlug,
      projectSlugs: projectIds.map((id) => state.projects.projects[id]?.slug ?? ""),
      bundle: includeBundle,
    });

    const progress = toast.loading("Preparing export...");
    try {
      const chunks: Uint8Array[] = [];
      const stream = projectsApi.exportTasks(
        {
          organizationId: orgId,
          projectIds,
          format: TaskExportFormat.CSV,
          includeBundle,
          timeZone: getBrowserTimeZone(),
          ...narrowing,
        },
        signal,
      );
      for await (const chunk of stream) {
        if (chunk.payload.length > 0) chunks.push(chunk.payload);
      }
      const blob = new Blob(chunks as BlobPart[], {
        type: includeBundle ? "application/zip" : "text/csv;charset=utf-8",
      });
      downloadBlob(blob, filename);
      toast.success(`Downloaded ${filename} (${formatFileSize(blob.size)})`, { id: progress });
    } catch (error) {
      toast.dismiss(progress);
      return rejectWithValue(error instanceof Error ? error.message : "Failed to export tasks");
    }
  },
);

export const createProject = createAsyncThunk<
  Project,
  CreateProjectRequest,
  { dispatch: AppDispatch; rejectValue: string }
>("projects/createProject", async (data, { getState, dispatch, rejectWithValue }) => {
  try {
    const state = getState() as RootState;
    const orgId = state.auth.currentOrganizationId;
    if (!orgId) return rejectWithValue("No organization selected");

    const response = await projectsApi.createProject(data, orgId);
    hydrateProjectTags(dispatch, [response.protoProject]);
    return response.project;
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to create project");
  }
});

export const updateProject = createAsyncThunk<
  Project,
  UpdateProjectRequest,
  { dispatch: AppDispatch; rejectValue: string }
>("projects/updateProject", async (data, { getState, dispatch, rejectWithValue }) => {
  try {
    const state = getState() as RootState;
    const orgId = state.auth.currentOrganizationId;
    if (!orgId) return rejectWithValue("No organization selected");

    const response = await projectsApi.updateProject(data, orgId);
    hydrateProjectTags(dispatch, [response.protoProject]);
    return response.project;
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to update project");
  }
});

export const deleteProject = createAsyncThunk<void, string, { rejectValue: string }>(
  "projects/deleteProject",
  async (projectId, { getState, rejectWithValue }) => {
    try {
      const state = getState() as RootState;
      const orgId = state.auth.currentOrganizationId;
      if (!orgId) return rejectWithValue("No organization selected");

      await projectsApi.deleteProject(projectId, orgId);
      const userId = state.auth.user?.id;
      if (userId) void dropStoredTasks({ organizationId: orgId, userId, projectId });
    } catch (error) {
      return rejectWithValue(error instanceof Error ? error.message : "Failed to delete project");
    }
  },
);

export const createTask = createAsyncThunk<
  { task: Task; updatedParent?: Task },
  CreateTaskRequest,
  { dispatch: AppDispatch; rejectValue: string }
>("projects/createTask", async (data, { getState, dispatch, rejectWithValue }) => {
  try {
    const state = getState() as RootState;
    const orgId = state.auth.currentOrganizationId;
    if (!orgId) return rejectWithValue("No organization selected");

    const response = await projectsApi.createTask(data, orgId);
    hydrateTaskTags(dispatch, [response.protoTask, response.protoUpdatedParent]);
    return { task: response.task, updatedParent: response.updatedParent };
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to create task");
  }
});

export const updateTask = createAsyncThunk<
  { task: Task; updatedParent?: Task; spawnedTask?: Task },
  UpdateTaskRequest,
  { dispatch: AppDispatch; rejectValue: string }
>("projects/updateTask", async (data, { getState, dispatch, rejectWithValue }) => {
  try {
    const state = getState() as RootState;
    const orgId = state.auth.currentOrganizationId;
    if (!orgId) return rejectWithValue("No organization selected");

    const response = await projectsApi.updateTask(data, orgId);
    hydrateTaskTags(dispatch, [
      response.protoTask,
      response.protoUpdatedParent,
      response.protoSpawnedTask,
    ]);
    // An edit writes new activity rows server-side; refetch so the activity
    // log reflects them without a page reload.
    dispatch(fetchActivities(data.id));
    return {
      task: response.task,
      updatedParent: response.updatedParent,
      spawnedTask: response.spawnedTask,
    };
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to update task");
  }
});

export const moveTask = createAsyncThunk<
  { task: Task; updatedParent?: Task; spawnedTask?: Task },
  MoveTaskRequest,
  { dispatch: AppDispatch; rejectValue: string }
>("projects/moveTask", async (data, { getState, dispatch, rejectWithValue }) => {
  try {
    const state = getState() as RootState;
    const orgId = state.auth.currentOrganizationId;
    if (!orgId) return rejectWithValue("No organization selected");

    const response = await projectsApi.moveTask(data, orgId);
    hydrateTaskTags(dispatch, [
      response.protoTask,
      response.protoUpdatedParent,
      response.protoSpawnedTask,
    ]);
    return {
      task: response.task,
      updatedParent: response.updatedParent,
      spawnedTask: response.spawnedTask,
    };
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to move task");
  }
});

export const deleteTask = createAsyncThunk<void, string, { rejectValue: string }>(
  "projects/deleteTask",
  async (taskId, { getState, rejectWithValue }) => {
    try {
      const state = getState() as RootState;
      const orgId = state.auth.currentOrganizationId;
      if (!orgId) return rejectWithValue("No organization selected");

      await projectsApi.deleteTask(taskId, orgId);
    } catch (error) {
      return rejectWithValue(error instanceof Error ? error.message : "Failed to delete task");
    }
  },
);

export const deleteTasks = createAsyncThunk<string[], string[], { rejectValue: string }>(
  "projects/deleteTasks",
  async (taskIds, { getState, rejectWithValue }) => {
    try {
      const state = getState() as RootState;
      const orgId = state.auth.currentOrganizationId;
      if (!orgId) return rejectWithValue("No organization selected");

      await projectsApi.deleteTasks(taskIds, orgId);
      return taskIds;
    } catch (error) {
      return rejectWithValue(error instanceof Error ? error.message : "Failed to delete tasks");
    }
  },
);

export const createFieldThunk = createAsyncThunk<
  FieldDefinition,
  {
    projectId: string;
    field: Omit<FieldDefinition, "id" | "projectId" | "createdAt" | "updatedAt">;
  },
  { rejectValue: string }
>("projects/createField", async ({ projectId, field }, { getState, rejectWithValue }) => {
  try {
    const state = getState() as RootState;
    const orgId = state.auth.currentOrganizationId;
    if (!orgId) return rejectWithValue("No organization selected");

    const response = await projectsApi.createField(projectId, field, orgId);
    return response.field;
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to create field");
  }
});

export const updateFieldThunk = createAsyncThunk<
  FieldDefinition,
  { projectId: string; fieldId: string; updates: Partial<FieldDefinition> },
  { dispatch: AppDispatch; rejectValue: string }
>(
  "projects/updateField",
  async ({ projectId, fieldId, updates }, { getState, dispatch, rejectWithValue }) => {
    try {
      const state = getState() as RootState;
      const orgId = state.auth.currentOrganizationId;
      if (!orgId) return rejectWithValue("No organization selected");

      const response = await projectsApi.updateField(projectId, fieldId, updates, orgId);
      return response.field;
    } catch (error) {
      // Callers show the edit before it is saved; reloading the project drops a refused one.
      void dispatch(fetchProject(projectId));
      return rejectWithValue(error instanceof Error ? error.message : "Failed to update field");
    }
  },
);

export const countTasksInStatus = createAsyncThunk<
  { count: number; capped: boolean },
  { projectId: string; statusId: string },
  { rejectValue: string }
>("projects/countTasksInStatus", async ({ projectId, statusId }, { getState, rejectWithValue }) => {
  try {
    const orgId = (getState() as RootState).auth.currentOrganizationId;
    if (!orgId) return rejectWithValue("No organization selected");
    return await projectsApi.countTasksInStatus(projectId, orgId, statusId);
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to count tasks");
  }
});

/** The server moves the tasks and removes the status together, or refuses both. */
export const deleteStatusThunk = createAsyncThunk<
  FieldDefinition,
  { projectId: string; statusId: string; moveToStatusId: string | null },
  { rejectValue: string }
>(
  "projects/deleteStatus",
  async ({ projectId, statusId, moveToStatusId }, { getState, rejectWithValue }) => {
    try {
      const orgId = (getState() as RootState).auth.currentOrganizationId;
      if (!orgId) return rejectWithValue("No organization selected");
      const response = await projectsApi.deleteStatus(projectId, statusId, moveToStatusId, orgId);
      if (response.movedTaskCount > 0) syncOpenProject(projectId);
      return response.field;
    } catch (error) {
      return rejectWithValue(error instanceof Error ? error.message : "Failed to delete status");
    }
  },
);

/** The store shows the new order at once; reloading the project drops a refused one. */
export const reorderFieldsThunk = createAsyncThunk<
  FieldDefinition[],
  { projectId: string; fieldIds: string[] },
  { dispatch: AppDispatch; rejectValue: string }
>(
  "projects/reorderFields",
  async ({ projectId, fieldIds }, { getState, dispatch, rejectWithValue }) => {
    try {
      const state = getState() as RootState;
      const orgId = state.auth.currentOrganizationId;
      if (!orgId) return rejectWithValue("No organization selected");

      const response = await projectsApi.reorderFields(projectId, fieldIds, orgId);
      return response.fields;
    } catch (error) {
      void dispatch(fetchProject(projectId));
      return rejectWithValue(error instanceof Error ? error.message : "Failed to reorder fields");
    }
  },
);

export const deleteFieldThunk = createAsyncThunk<
  { projectId: string; fieldId: string },
  { projectId: string; fieldId: string },
  { rejectValue: string }
>("projects/deleteField", async ({ projectId, fieldId }, { getState, rejectWithValue }) => {
  try {
    const state = getState() as RootState;
    const orgId = state.auth.currentOrganizationId;
    if (!orgId) return rejectWithValue("No organization selected");

    await projectsApi.deleteField(projectId, fieldId, orgId);
    return { projectId, fieldId };
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to delete field");
  }
});

export const createViewThunk = createAsyncThunk<
  ViewConfig,
  {
    projectId: string;
    name: string;
    definition: ViewDefinition;
    visibility: ViewVisibility;
  },
  { rejectValue: string }
>(
  "projects/createView",
  async ({ projectId, name, definition, visibility }, { getState, rejectWithValue }) => {
    try {
      const state = getState() as RootState;
      const orgId = state.auth.currentOrganizationId;
      if (!orgId) return rejectWithValue("No organization selected");

      const response = await projectsApi.createView(
        projectId,
        { name, definition, visibility },
        orgId,
      );
      return response.view;
    } catch (error) {
      return rejectWithValue(error instanceof Error ? error.message : "Failed to create view");
    }
  },
);

export const updateViewThunk = createAsyncThunk<
  ViewConfig,
  {
    projectId: string;
    viewId: string;
    updates: { name?: string; definition?: ViewDefinition; visibility?: ViewVisibility };
  },
  { rejectValue: string }
>("projects/updateView", async ({ projectId, viewId, updates }, { getState, rejectWithValue }) => {
  try {
    const state = getState() as RootState;
    const orgId = state.auth.currentOrganizationId;
    if (!orgId) return rejectWithValue("No organization selected");

    const response = await projectsApi.updateView(projectId, viewId, updates, orgId);
    return response.view;
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to update view");
  }
});

export const deleteViewThunk = createAsyncThunk<
  { projectId: string; viewId: string },
  { projectId: string; viewId: string },
  { rejectValue: string }
>("projects/deleteView", async ({ projectId, viewId }, { getState, rejectWithValue }) => {
  try {
    const state = getState() as RootState;
    const orgId = state.auth.currentOrganizationId;
    if (!orgId) return rejectWithValue("No organization selected");

    await projectsApi.deleteView(projectId, viewId, orgId);
    return { projectId, viewId };
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to delete view");
  }
});

/** The catalog is the same for every project and caller, so one fetch serves the session. */
export const fetchViewCatalog = createAsyncThunk<ViewCatalog, void, { rejectValue: string }>(
  "projects/fetchViewCatalog",
  async (_, { rejectWithValue }) => {
    try {
      return await projectsApi.getViewCatalog();
    } catch (error) {
      return rejectWithValue(
        error instanceof Error ? error.message : "Failed to load the view catalog",
      );
    }
  },
  {
    condition: (_, { getState }) => {
      const state = getState() as RootState;
      return state.projects.viewCatalog === null && !state.projects.viewCatalogLoading;
    },
  },
);

export const bulkUpdateTasksThunk = createAsyncThunk<
  Task[],
  {
    taskIds: string[];
    updates: {
      status?: string;
      priority?: string;
      assigneeIds?: string[];
      sprintId?: string | null;
    };
  },
  { dispatch: AppDispatch; rejectValue: string }
>(
  "projects/bulkUpdateTasks",
  async ({ taskIds, updates }, { getState, dispatch, rejectWithValue }) => {
    try {
      const state = getState() as RootState;
      const orgId = state.auth.currentOrganizationId;
      if (!orgId) return rejectWithValue("No organization selected");

      const response = await projectsApi.bulkUpdateTasks(taskIds, updates, orgId);
      hydrateTaskTags(dispatch, response.protoTasks);
      return response.tasks;
    } catch (error) {
      return rejectWithValue(
        error instanceof Error ? error.message : "Failed to bulk update tasks",
      );
    }
  },
);

export const fetchActivities = createAsyncThunk<
  { taskId: string; activities: TaskActivity[] },
  string,
  { rejectValue: string }
>("projects/fetchActivities", async (taskId, { getState, rejectWithValue }) => {
  try {
    const state = getState() as RootState;
    const orgId = state.auth.currentOrganizationId;
    if (!orgId) return rejectWithValue("No organization selected");

    const response = await projectsApi.listActivities(taskId, orgId);
    return { taskId, activities: response.activities };
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to fetch activities");
  }
});
