import { filesApi } from "@shared/files/filesApi";
import type { TreeNode } from "@uniffy/proto/files/v1/files_pb";

/** Every trashed folder inside costs its own requests. */
export const MAX_FOLDERS_CHECKED = 40;

export interface KeptFiles {
  count: number;
  /** There can be more than were counted. */
  more: boolean;
}

function filesIn(nodes: readonly TreeNode[]): number {
  return nodes.reduce(
    (sum, node) => sum + node.childCount - node.children.length + filesIn(node.children),
    0,
  );
}

async function trashedFoldersIn(organizationId: string, folderId: string): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await filesApi.listTrash({ organizationId, folderId, cursor });
    ids.push(...page.folders.map((folder) => folder.id));
    // A page lists folders before files, so one with a file is the last with folders.
    cursor = page.files.length > 0 ? undefined : page.nextCursor;
  } while (cursor && ids.length < MAX_FOLDERS_CHECKED);
  return ids;
}

/**
 * Files below a trashed folder that nobody deleted. A folder can go to the trash without its
 * content, which then shows in no list, but deleting the folder for good takes it along.
 */
export async function keptFilesIn(organizationId: string, folderId: string): Promise<KeptFiles> {
  let count = 0;
  let more = false;
  let checked = 0;
  let level = [folderId];
  while (level.length > 0) {
    const batch = level.slice(0, MAX_FOLDERS_CHECKED - checked);
    if (batch.length < level.length) more = true;
    if (batch.length === 0) break;
    checked += batch.length;
    const [files, trees, trashed] = await Promise.all([
      filesApi.listFiles({ organizationId, folderIds: batch, pageSize: 1 }),
      Promise.all(batch.map((id) => filesApi.getFilesTree({ organizationId, rootFolderId: id }))),
      Promise.all(batch.map((id) => trashedFoldersIn(organizationId, id))),
    ]);
    count += files.totalCount ?? files.files.length;
    more ||= files.totalCountCapped;
    for (const tree of trees) count += filesIn(tree.nodes);
    level = trashed.flat();
  }
  return { count, more };
}

/** What deleting a trashed folder for good takes along. */
export function deleteFolderQuestion(name: string, { count, more }: KeptFiles): string {
  if (count === 0)
    return `"${name}" and everything in it will be deleted forever. This cannot be undone.`;
  if (count === 1 && !more)
    return `"${name}" still holds 1 file that was never deleted. It will be deleted forever with the folder. Restore the folder to keep it.`;
  const number = `${count.toLocaleString("en-US")}${more ? " or more" : ""}`;
  return `"${name}" still holds ${number} files that were never deleted. They will be deleted forever with the folder. Restore the folder to keep them.`;
}
