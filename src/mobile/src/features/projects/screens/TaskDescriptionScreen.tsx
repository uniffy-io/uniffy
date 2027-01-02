import React, { useMemo } from "react";
import { useLocalSearchParams } from "expo-router";
import { useProject, useTask } from "@features/projects/useProjects";
import { NotOpened } from "@shared/components/ErrorState";
import { DescriptionEditor } from "@shared/editor/DescriptionEditor";
import { readState } from "@shared/lib/failedRead";
import { roleCanEdit } from "@shared/permissions/contentRoles";

export function TaskDescriptionScreen() {
  const { taskId } = useLocalSearchParams<{ taskId: string }>();
  const taskQuery = useTask(taskId);
  const task = taskQuery.data;
  // A task is open to whom its project is open.
  const projectQuery = useProject(task?.projectId);
  const project = projectQuery.data;
  const canEdit = roleCanEdit(project?.userRole);
  const missing = task ? projectQuery : taskQuery;
  return (
    <DescriptionEditor
      contentType="TASK"
      item={useMemo(
        () =>
          task && project
            ? { id: task.id, description: task.description, canEdit, isLive: true }
            : undefined,
        [task, project, canEdit],
      )}
      readAt={taskQuery.dataUpdatedAt}
      allowedAt={projectQuery.dataUpdatedAt}
      state={readState(missing)}
      error={
        <NotOpened
          what="task"
          error={missing.error}
          retrying={missing.isFetching}
          onRetry={() => void missing.refetch()}
        />
      }
      place="projects"
      placeholder="What has to be done"
    />
  );
}
