import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@core/providers/AuthContext";
import { projectsApi } from "@features/projects/projectsApi";
import type { SerializedTask } from "@features/projects/projectsSerializer";
import { findTaskByKey, parseTaskKey } from "@features/projects/taskKey";
import { projectsListOptions } from "@features/projects/useProjects";

/** Finds the task a typed key such as MOB-26 names. Any other text finds nothing. */
export function useTaskKeyLookup() {
  const { organizationId, user } = useAuth();
  const queryClient = useQueryClient();
  const userId = user?.id;
  return useCallback(
    async (text: string, signal?: AbortSignal): Promise<SerializedTask | null> => {
      const key = parseTaskKey(text);
      if (!key || !organizationId) return null;
      const projects = await queryClient.ensureQueryData(
        projectsListOptions(organizationId, userId),
      );
      return findTaskByKey(organizationId, key, projects, projectsApi.listTasks, signal);
    },
    [queryClient, organizationId, userId],
  );
}
