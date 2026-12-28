import { useMemo } from "react";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  FilterLogic,
  SortDirection,
  TaskFilterOperator,
  TaskPseudoField,
} from "@uniffy/proto/projects/v1/projects_pb";
import { useAuth } from "@core/providers/AuthContext";
import { projectQueryKey } from "@features/projects/projectViewsCache";
import { fetchAllPages } from "@shared/lib/fetchAllPages";
import { useTheme } from "@shared/hooks/useTheme";
import { projectsApi } from "@features/projects/projectsApi";
import { projectShades } from "@features/projects/projectShades";
import {
  projectToPlain,
  taskToPlain,
  activityToPlain,
  sprintToPlain,
  STATUS_FIELD_ID,
  type SerializedTask,
} from "@features/projects/projectsSerializer";
import { EMPTY_TASK_SET, shownTasks, type TaskSet } from "@features/projects/taskSet";
import { taskSetKey, taskSyncOptions } from "@features/projects/taskSetSync";
import { fieldRef, pseudoRef } from "@features/projects/viewDefinition";

// The ListProjects handler clamps larger requests to this size.
const PROJECT_PAGE_SIZE = 100;

export function useProjectsList() {
  const { organizationId, user } = useAuth();

  return useQuery({
    queryKey: ["projects", organizationId, user?.id],
    queryFn: async ({ signal }) => {
      const projects = await fetchAllPages(
        async (page) => {
          const response = await projectsApi.listProjects(
            {
              organizationId: organizationId!,
              pagination: { page, pageSize: PROJECT_PAGE_SIZE },
            },
            { signal },
          );
          return { items: response.projects, totalPages: response.pagination?.totalPages ?? 1 };
        },
        { key: (project) => project.id },
      );
      return projects.map(projectToPlain);
    },
    enabled: !!organizationId,
  });
}

/** Icon shade by project id; empty until the list is in. */
export function useProjectShades(): Record<string, string> {
  const { user } = useAuth();
  const { data: projects } = useProjectsList();
  return useMemo(() => projectShades(projects ?? [], user?.id ?? ""), [projects, user?.id]);
}

/** One project's shade, the app accent while it is unknown. */
export function useProjectShade(projectId: string | undefined): string {
  const T = useTheme();
  const shades = useProjectShades();
  return (projectId && shades[projectId]) || T.accent;
}

export function useProject(projectId: string | undefined) {
  const { organizationId, user } = useAuth();

  return useQuery({
    queryKey: projectQueryKey(organizationId, projectId, user?.id),
    queryFn: async () => {
      const response = await projectsApi.getProject({
        organizationId: organizationId!,
        projectId: projectId!,
      });
      if (!response.project) throw new Error("Project not found");
      return projectToPlain(response.project);
    },
    enabled: !!organizationId && !!projectId,
  });
}

// Each page must finish inside the default interactive RPC deadline on a mobile network.
const TASK_PAGE_SIZE = 500;
const NO_TASKS: SerializedTask[] = [];

export interface ProjectTasks {
  /** Empty until all of them are in, so no screen shows a count or a total that is not final. */
  tasks: SerializedTask[];
  complete: boolean;
  /** The last read failed. Tasks that were complete before it stay. */
  failed: boolean;
  retry: () => void;
}

/** All tasks of a project, loaded once and kept current through its change feed. */
export function useProjectTasks(projectId: string | undefined): ProjectTasks {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();

  const { data: set } = useQuery<TaskSet>({
    queryKey: taskSetKey(organizationId, projectId),
    queryFn: skipToken,
    // The set shares its rows between versions by itself; comparing 50,000 of them is slow.
    structuralSharing: false,
  });
  const { isError, refetch } = useQuery(
    taskSyncOptions(queryClient, organizationId, projectId, async (cursor, signal) => {
      const page = await projectsApi.syncProjectTasks(
        {
          organizationId: organizationId!,
          projectId: projectId!,
          cursor,
          limit: TASK_PAGE_SIZE,
        },
        { signal },
      );
      return {
        tasks: page.tasks.map(taskToPlain),
        removedTaskIds: page.removedTaskIds,
        cursor: page.nextCursor,
        hasMore: page.hasMore,
        reset: page.reset,
      };
    }),
  );

  const { rows, edits, complete } = set ?? EMPTY_TASK_SET;
  const tasks = useMemo(
    () => (complete ? shownTasks({ rows, edits }) : NO_TASKS),
    [rows, edits, complete],
  );
  return { tasks, complete, failed: isError, retry: () => void refetch() };
}

const OPEN_TASKS_LIMIT = 200;

/** The first open tasks of a project by number, for a picker that offers them all at once. */
export function useOpenTasks(projectId: string | undefined) {
  const { organizationId } = useAuth();

  return useQuery({
    queryKey: ["open-tasks", organizationId, projectId],
    queryFn: async ({ signal }) => {
      const response = await projectsApi.listTasks(
        {
          organizationId: organizationId!,
          projectId: projectId!,
          limit: OPEN_TASKS_LIMIT,
          filter: {
            logic: FilterLogic.AND,
            nodes: [
              {
                node: {
                  case: "condition",
                  value: {
                    field: pseudoRef(TaskPseudoField.COMPLETED_AT),
                    operator: TaskFilterOperator.IS_EMPTY,
                  },
                },
              },
            ],
          },
          sort: [{ field: pseudoRef(TaskPseudoField.NUMBER), direction: SortDirection.ASC }],
        },
        { signal },
      );
      return response.tasks.map(taskToPlain);
    },
    enabled: !!organizationId && !!projectId,
  });
}

export interface StatusTaskCount {
  count: number;
  /** The server stopped counting; there are more. */
  capped: boolean;
}

/** How many tasks use each status, without loading them. */
export function useStatusTaskCounts(projectId: string | undefined, statusIds: string[]) {
  const { organizationId } = useAuth();

  return useQuery({
    queryKey: ["status-task-counts", organizationId, projectId, statusIds],
    queryFn: async ({ signal }) => {
      const answers = await Promise.all(
        statusIds.map((statusId) =>
          projectsApi.listTasks(
            {
              organizationId: organizationId!,
              projectId: projectId!,
              limit: 1,
              filter: {
                logic: FilterLogic.AND,
                nodes: [
                  {
                    node: {
                      case: "condition",
                      value: {
                        field: fieldRef(STATUS_FIELD_ID),
                        operator: TaskFilterOperator.IS,
                        value: { value: { case: "ids", value: { ids: [statusId] } } },
                      },
                    },
                  },
                ],
              },
            },
            { signal },
          ),
        ),
      );
      return new Map<string, StatusTaskCount>(
        answers.map(({ totalCount, totalCountCapped }, index) => [
          statusIds[index],
          { count: totalCount ?? 0, capped: totalCountCapped },
        ]),
      );
    },
    enabled: !!organizationId && !!projectId && statusIds.length > 0,
  });
}

export function useTask(taskId: string | undefined) {
  const { organizationId } = useAuth();

  return useQuery({
    queryKey: ["task", organizationId, taskId],
    queryFn: async () => {
      const response = await projectsApi.getTask({
        organizationId: organizationId!,
        taskId: taskId!,
      });
      if (!response.task) throw new Error("Task not found");
      return taskToPlain(response.task);
    },
    enabled: !!organizationId && !!taskId,
  });
}

export function useProjectSprints(projectId: string | undefined) {
  const { organizationId } = useAuth();

  return useQuery({
    queryKey: ["sprints", organizationId, projectId],
    queryFn: async () => {
      const response = await projectsApi.listSprints({
        organizationId: organizationId!,
        projectId: projectId!,
        includeClosed: true,
      });
      return response.sprints.map(sprintToPlain);
    },
    enabled: !!organizationId && !!projectId,
  });
}

export function useTaskWatchers(taskId: string | undefined) {
  const { organizationId } = useAuth();

  return useQuery({
    queryKey: ["task-watchers", organizationId, taskId],
    queryFn: async () => {
      const response = await projectsApi.listTaskWatchers({
        organizationId: organizationId!,
        taskId: taskId!,
      });
      return {
        watcherIds: response.watcherUserIds,
        count: response.watcherCount,
      };
    },
    enabled: !!organizationId && !!taskId,
  });
}

export function useTaskActivities(taskId: string | undefined) {
  const { organizationId } = useAuth();

  return useQuery({
    queryKey: ["task-activities", organizationId, taskId],
    queryFn: async () => {
      const response = await projectsApi.listActivities({
        organizationId: organizationId!,
        taskId: taskId!,
      });
      return response.activities.map(activityToPlain);
    },
    enabled: !!organizationId && !!taskId,
  });
}
