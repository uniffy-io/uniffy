import { useMemo } from "react";
import { MY_TASKS_DIALOG_ROWS, useMyTasks } from "@/features/dashboard/hooks/useMyTasks";
import type { TaskHit } from "@/features/projects/hooks/useTaskSearch";

/**
 * The person's open tasks across their projects, most urgent first: overdue, due today, then
 * upcoming. The server picks the rows, so no project's task list has to load for it.
 */
export function useAssignedTasks(): TaskHit[] {
  const { overdue, dueToday, upcoming, projects } = useMyTasks(MY_TASKS_DIALOG_ROWS);

  return useMemo(
    () =>
      [...overdue, ...dueToday, ...upcoming].map((task) => {
        const project = projects[task.projectId];
        return {
          id: task.taskId,
          title: task.title,
          code: project?.slug ? `${project.slug.toUpperCase()}-${task.number}` : null,
          type: task.taskType || "task",
          projectId: task.projectId,
          projectName: project?.name ?? "",
        };
      }),
    [overdue, dueToday, upcoming, projects],
  );
}
