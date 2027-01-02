import type { FolderNode } from "@features/files/fileSerializer";
import type { FilesSortKey, SortDir } from "@features/files/folderFiles";

// Files sort on the server. Folders sort here, and carry no size, so a size
// sort leaves them in tree order.
export function sortFolders(nodes: FolderNode[], key: FilesSortKey, dir: SortDir): FolderNode[] {
  if (key !== "name") return nodes;
  const factor = dir === "asc" ? 1 : -1;
  return [...nodes].sort(
    (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) * factor,
  );
}

/** A folder and the one it is in. `parent` is null in the root. */
export function findFolder(
  nodes: FolderNode[],
  id: string,
  parent: FolderNode | null = null,
): { folder: FolderNode; parent: FolderNode | null } | null {
  for (const node of nodes) {
    if (node.id === id) return { folder: node, parent };
    const found = findFolder(node.children, id, node);
    if (found) return found;
  }
  return null;
}

type FolderOption = { id: string; name: string; depth: number };

// Flat list of folders for the move picker. Skips any subtree rooted at an id
// in `excludeIds` so a folder can never be moved into itself or a descendant.
export function flattenFolders(
  nodes: FolderNode[],
  excludeIds: ReadonlySet<string>,
  depth = 0,
): FolderOption[] {
  const out: FolderOption[] = [];
  for (const node of nodes) {
    if (excludeIds.has(node.id)) continue;
    out.push({ id: node.id, name: node.name, depth });
    out.push(...flattenFolders(node.children, excludeIds, depth + 1));
  }
  return out;
}

/** All folders at any depth, each one before those inside of it. */
export function allFolders(nodes: FolderNode[]): FolderNode[] {
  return nodes.flatMap((node) => [node, ...allFolders(node.children)]);
}
