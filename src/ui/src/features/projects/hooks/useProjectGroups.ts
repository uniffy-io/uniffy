import { useMemo } from "react";
import { useAppSelector } from "@/app/hooks";
import { selectProjects } from "@/features/projects/store/projectsSlice";
import { groupProjects, type ProjectGroup } from "@/features/projects/utils/projectGroups";
import { projectShades } from "@/features/projects/utils/projectShades";

/** Projects as the sidebar lists them, and the icon shade each one wears on every surface. */
export function useProjectGroups(): { groups: ProjectGroup[]; shades: Record<string, string> } {
  const projects = useAppSelector(selectProjects);
  const currentUserId = useAppSelector((state) => state.auth.user?.id ?? "");
  return useMemo(() => {
    const groups = groupProjects(projects, currentUserId);
    return { groups, shades: projectShades(groups) };
  }, [projects, currentUserId]);
}
