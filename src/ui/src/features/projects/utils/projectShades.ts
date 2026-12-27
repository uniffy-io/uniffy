import { brandAxisColor } from "@/config/theme/brandGradients";
import type { ProjectGroup } from "@/features/projects/utils/projectGroups";

/** One sweep of the brand axis down the project list: where a project sits decides its shade. */
export function projectShades(groups: readonly ProjectGroup[]): Record<string, string> {
  const ids = groups.flatMap((group) => group.projects.map((project) => project.id));
  const last = Math.max(1, ids.length - 1);
  return Object.fromEntries(ids.map((id, index) => [id, brandAxisColor(index / last)]));
}
