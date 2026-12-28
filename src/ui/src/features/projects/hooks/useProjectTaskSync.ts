import { useEffect } from "react";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
import { watchProjectTasks } from "@/features/projects/sync/taskSync";

/** Loads a project's tasks and keeps them current while the caller is mounted. */
export function useProjectTaskSync(projectId: string | null | undefined): void {
  const dispatch = useAppDispatch();
  const organizationId = useAppSelector((state) => state.auth.currentOrganizationId);
  const userId = useAppSelector((state) => state.auth.user?.id);

  useEffect(() => {
    if (!projectId || !organizationId || !userId) return;
    return watchProjectTasks(dispatch, projectId);
  }, [dispatch, projectId, organizationId, userId]);
}
