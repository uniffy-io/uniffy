import { useAppSelector } from "@/app/hooks";
import {
  selectSubtaskProgress,
  selectTasksComplete,
  type SubtaskProgress,
} from "@/features/projects/store/projectsSlice";
import type { Task } from "@/features/projects/types/project";

/** Null for a task without subtasks, and while its project still loads and the count could climb. */
export function useSubtaskProgress(task: Task): SubtaskProgress | null {
  const complete = useAppSelector(selectTasksComplete(task.projectId));
  // Two numbers, so a row renders again only when its own count moves.
  const total = useAppSelector((state) => selectSubtaskProgress(state).get(task.id)?.total ?? 0);
  const completed = useAppSelector(
    (state) => selectSubtaskProgress(state).get(task.id)?.completed ?? 0,
  );
  return complete && total > 0 ? { total, completed } : null;
}
