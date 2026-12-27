import type { Project } from "@/features/projects/types";
import { bucketForContent, type ContentBucket } from "@/shared/utils/contentRoles";

export interface ProjectGroup {
  id: ContentBucket;
  label: string;
  projects: Project[];
}

const GROUP_LABELS: Record<ContentBucket, string> = {
  personal: "Personal",
  shared: "Shared with me",
  organization: "Organization",
};
const GROUP_ORDER: readonly ContentBucket[] = ["personal", "shared", "organization"];

/** Projects by who can see them, list order kept; a group with nothing in it is left out. */
export function groupProjects(projects: readonly Project[], currentUserId: string): ProjectGroup[] {
  const byBucket: Record<ContentBucket, Project[]> = { personal: [], shared: [], organization: [] };
  for (const project of projects) {
    const { ownerId, accessMode } = project;
    byBucket[bucketForContent({ ownerId, accessMode, currentUserId })].push(project);
  }
  return GROUP_ORDER.filter((id) => byBucket[id].length > 0).map((id) => ({
    id,
    label: GROUP_LABELS[id],
    projects: byBucket[id],
  }));
}
