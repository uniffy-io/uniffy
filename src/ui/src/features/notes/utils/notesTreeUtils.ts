import { NodeType } from "@uniffy/proto/notes/v1/notes_pb";
import { AccessMode } from "@uniffy/proto/common/v1/common_pb";
import { bucketForContent } from "@/shared/utils/contentRoles";

/** The live sidebar sections; the trash is listed apart, flat. */
export type TreeSection = "personal" | "shared" | "organization";

export const TREE_SECTIONS: readonly TreeSection[] = ["personal", "shared", "organization"];

export type TreeNodeType = "note" | "folder" | "canvas";

export function isTreeSection(key: string): key is TreeSection {
  return (TREE_SECTIONS as readonly string[]).includes(key);
}

export function nodeTypeToTreeType(nodeType: NodeType): TreeNodeType {
  if (nodeType === NodeType.FOLDER) return "folder";
  if (nodeType === NodeType.CANVAS) return "canvas";
  return "note";
}

export function treeTypeToNodeType(type: TreeNodeType): NodeType {
  if (type === "folder") return NodeType.FOLDER;
  if (type === "canvas") return NodeType.CANVAS;
  return NodeType.NOTE;
}

/** The section the server lists a live note in for this viewer; `accessMode` is the resolved one. */
export function sectionForNote(
  note: { accessMode: number; ownerId: string },
  viewerId: string,
): TreeSection {
  return bucketForContent({
    ownerId: note.ownerId,
    accessMode: note.accessMode,
    currentUserId: viewerId,
  });
}

/** Access mode a note created at the top of a section, or in one of its folders, starts with. */
export function accessModeForSection(section: TreeSection): AccessMode {
  return section === "organization" ? AccessMode.OPEN_TO_ORG : AccessMode.OWNER_ONLY;
}

/** Folders first, then title, case and accent insensitive: the order the server pages in. */
export function compareTreeEntries(
  a: { type: TreeNodeType; title: string; id: string },
  b: { type: TreeNodeType; title: string; id: string },
): number {
  const aFolder = a.type === "folder";
  const bFolder = b.type === "folder";
  if (aFolder !== bFolder) return aFolder ? -1 : 1;
  const byTitle = a.title.localeCompare(b.title, undefined, { sensitivity: "base" });
  if (byTitle !== 0) return byTitle;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export interface BreadcrumbItem {
  id: string;
  title: string;
  isFolder: boolean;
}

/** The path to a note: its visible ancestors, root first, then the note itself. */
export function buildBreadcrumbs(
  ancestors: ReadonlyArray<{ id: string; title: string; nodeType: NodeType }> | undefined,
  note: { id: string; title: string; nodeType: NodeType },
): BreadcrumbItem[] {
  return [...(ancestors ?? []), note].map((item) => ({
    id: item.id,
    title: item.title,
    isFolder: item.nodeType === NodeType.FOLDER,
  }));
}
