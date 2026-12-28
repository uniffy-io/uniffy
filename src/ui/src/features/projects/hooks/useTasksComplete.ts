import { useAppSelector } from "@/app/hooks";
import { selectTasksComplete } from "@/features/projects/store/projectsSlice";

/** Whether the open project is loaded to its end, so what a view counts is the real number. */
export function useTasksComplete(): boolean {
  return useAppSelector((state) =>
    selectTasksComplete(state.projects.currentProjectId ?? "")(state),
  );
}
