import { bucketForContent } from "@shared/permissions/contentRoles";
import { brandAxisColor } from "@theme/brandRamp";
import type { SerializedProject } from "@features/projects/projectsSerializer";

const BUCKET_ORDER = ["personal", "shared", "organization"];

type ShadedProject = Pick<SerializedProject, "id" | "ownerId" | "accessMode">;

/**
 * One sweep of the brand axis over the projects, in the order the web sidebar lists them, so a
 * project wears the same shade on both clients.
 */
export function projectShades(
  projects: readonly ShadedProject[],
  currentUserId: string,
): Record<string, string> {
  const rank = ({ ownerId, accessMode }: ShadedProject) =>
    BUCKET_ORDER.indexOf(bucketForContent({ ownerId, accessMode, currentUserId }));
  const ordered = [...projects].sort((a, b) => rank(a) - rank(b));
  const last = Math.max(1, ordered.length - 1);
  return Object.fromEntries(ordered.map(({ id }, index) => [id, brandAxisColor(index / last)]));
}
