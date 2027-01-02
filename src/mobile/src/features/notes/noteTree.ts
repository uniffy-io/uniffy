import { AccessMode } from "@uniffy/proto/common/v1/common_pb";
import { NodeType, NoteListOrder, NoteSection } from "@uniffy/proto/notes/v1/notes_pb";
import { formatRelativeSeconds } from "@shared/lib/dateFormatting";
import { bucketForNote } from "@features/notes/noteSerializer";
import type { ContentBucket, PlainTimestamp, SerializedNote } from "@features/notes/noteSerializer";

export const NOTE_PAGE_SIZE = 200;

export interface TreeNode {
  id: string;
  title: string;
  type: "note" | "folder";
  /** Canvas boards are notes structurally, but their body is board JSON, so no
   * surface may open them in the markdown editor. */
  isCanvas: boolean;
  icon?: { type: string; value: string };
  parentId?: string;
  accessMode: number;
  ownerId: string;
  /** A live child the viewer can see exists within the listing's section and node types. */
  hasChildren: boolean;
  updatedAt?: PlainTimestamp;
  ownerInfo?: { id: string; name: string; email: string };
  isShared?: boolean;
  editedAt?: string;
  tags?: string[];
  refCount?: number;
}

export type TreeOrder = "tree" | "recent";

export interface NoteTreePage {
  nodes: TreeNode[];
  nextCursor: string | null;
  /** Set on the first page of a listing that asked for counts. */
  counts?: { total: number; folders: number; capped: boolean };
}

/** Loaded pages as one list; a row a later page repeats keeps its first position. */
export function flattenTreePages(pages: NoteTreePage[] | undefined): TreeNode[] {
  if (!pages) return [];
  const seen = new Set<string>();
  const nodes: TreeNode[] = [];
  for (const page of pages) {
    for (const node of page.nodes) {
      if (seen.has(node.id)) continue;
      seen.add(node.id);
      nodes.push(node);
    }
  }
  return nodes;
}

export const NOTE_SECTION_FOR_BUCKET: Record<ContentBucket, NoteSection> = {
  personal: NoteSection.PERSONAL,
  shared: NoteSection.SHARED,
  organization: NoteSection.ORGANIZATION,
};

export const NOTE_LIST_ORDER_FOR: Record<TreeOrder, NoteListOrder> = {
  tree: NoteListOrder.TREE,
  recent: NoteListOrder.RECENT,
};

export function noteToTreeNode(note: SerializedNote): TreeNode {
  const isFolder = note.nodeType === NodeType.FOLDER;
  return {
    id: note.id,
    title: note.title,
    type: isFolder ? "folder" : "note",
    isCanvas: note.nodeType === NodeType.CANVAS,
    icon: note.icon,
    parentId: note.parentId,
    accessMode: note.accessMode,
    ownerId: note.ownerId,
    hasChildren: note.hasChildren,
    updatedAt: note.updatedAt,
    ownerInfo: note.ownerInfo,
    isShared: note.sharedWith != null && note.sharedWith.length > 0,
    editedAt: note.updatedAt ? formatRelativeSeconds(note.updatedAt.seconds) : "just now",
    tags: note.tags.length > 0 ? note.tags.map((t) => t.name) : undefined,
    refCount: isFolder ? undefined : note.outgoingReferences.length,
  };
}

function compareIds(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** The order the server pages in: folders first then title for the tree, newest edit first for recent. */
export function compareTreeNodes(order: TreeOrder): (a: TreeNode, b: TreeNode) => number {
  if (order === "recent") {
    return (a, b) => {
      const diff =
        (b.updatedAt?.seconds ?? 0) - (a.updatedAt?.seconds ?? 0) ||
        (b.updatedAt?.nanos ?? 0) - (a.updatedAt?.nanos ?? 0);
      return diff !== 0 ? diff : compareIds(b.id, a.id);
    };
  }
  return (a, b) => {
    const rank = (a.type === "folder" ? 0 : 1) - (b.type === "folder" ? 0 : 1);
    if (rank !== 0) return rank;
    const title = a.title.localeCompare(b.title, undefined, { sensitivity: "base" });
    return title !== 0 ? title : compareIds(a.id, b.id);
  };
}

export interface NoteStream {
  /** Rows loaded so far, in server order. */
  items: TreeNode[];
  /** The server holds more rows past the last one. */
  hasMore: boolean;
}

export interface MergedStreams {
  items: TreeNode[];
  /** Streams whose next page decides what shows next. */
  limiting: number[];
}

/**
 * Merges independently paged streams into one ordered list. A row past the last loaded row of a
 * stream that still has more stays hidden, so a later page never lands above rows already shown.
 */
export function mergeNoteStreams(streams: NoteStream[], order: TreeOrder): MergedStreams {
  const compare = compareTreeNodes(order);
  let frontier: TreeNode | null = null;
  let blocked = false;
  for (const stream of streams) {
    if (!stream.hasMore) continue;
    const last = stream.items[stream.items.length - 1];
    if (!last) {
      blocked = true;
      continue;
    }
    if (!frontier || compare(last, frontier) < 0) frontier = last;
  }

  const limiting: number[] = [];
  streams.forEach((stream, index) => {
    if (!stream.hasMore) return;
    const last = stream.items[stream.items.length - 1];
    if (!last || (frontier && compare(last, frontier) === 0)) limiting.push(index);
  });
  if (blocked) return { items: [], limiting };

  const seen = new Set<string>();
  const items: TreeNode[] = [];
  for (const stream of streams) {
    for (const item of stream.items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      if (frontier && compare(item, frontier) > 0) continue;
      items.push(item);
    }
  }
  items.sort(compare);
  return { items, limiting };
}

/** Where a note sits for the viewer: enough to name the lists a change reaches. */
export interface NotePlacement {
  id: string;
  parentId: string | null;
  accessMode: number;
  ownerId: string;
}

export function placementOf(node: {
  id: string;
  parentId?: string | null;
  accessMode: number;
  ownerId: string;
}): NotePlacement {
  return {
    id: node.id,
    parentId: node.parentId || null,
    accessMode: node.accessMode,
    ownerId: node.ownerId,
  };
}

/**
 * The access a note takes in another place, or undefined when it keeps its own. A folder holds
 * notes of the organization or personal ones, and only a step between the two changes who can open
 * the note: one that is shared with a few people stays shared with them.
 */
export function accessAfterMove(from: number, to: number): AccessMode | undefined {
  const crosses = (from === AccessMode.OPEN_TO_ORG) !== (to === AccessMode.OPEN_TO_ORG);
  return crosses ? (to as AccessMode) : undefined;
}

export function sectionOfPlacement(placement: NotePlacement, userId: string): ContentBucket {
  return bucketForNote(placement.accessMode, placement.ownerId, userId);
}

export const noteTreeKeys = {
  all: (orgId: string | null) => ["notes-tree", orgId] as const,
  roots: (orgId: string | null, userId: string | undefined, section: ContentBucket) =>
    ["notes-tree", orgId, userId, "roots", section] as const,
  rootsInOrder: (
    orgId: string | null,
    userId: string | undefined,
    section: ContentBucket,
    order: TreeOrder,
  ) => ["notes-tree", orgId, userId, "roots", section, order] as const,
  children: (orgId: string | null, userId: string | undefined, parentId: string) =>
    ["notes-tree", orgId, userId, "children", parentId] as const,
  childrenInOrder: (
    orgId: string | null,
    userId: string | undefined,
    parentId: string,
    order: TreeOrder,
  ) => ["notes-tree", orgId, userId, "children", parentId, order] as const,
  folders: (orgId: string | null, userId: string | undefined, section: ContentBucket) =>
    ["notes-tree", orgId, userId, "folders", section] as const,
  folderBranch: (
    orgId: string | null,
    userId: string | undefined,
    section: ContentBucket,
    parentId: string | null,
  ) => ["notes-tree", orgId, userId, "folders", section, parentId ?? ""] as const,
  trash: (orgId: string | null, userId: string | undefined) =>
    ["notes-trash", orgId, userId] as const,
};

/** A capped server count reads as "10,000+". */
export function formatNoteCount(count: number, capped: boolean): string {
  const shown = count.toLocaleString("en-US");
  return capped ? `${shown}+` : shown;
}

export function folderSummary(
  totalCount: number,
  folderCount: number,
  capped: boolean,
): string | null {
  if (totalCount === 0) return null;
  if (capped) return `${formatNoteCount(totalCount, true)} items`;
  const noteCount = totalCount - folderCount;
  const parts: string[] = [];
  if (folderCount > 0) {
    parts.push(
      `${formatNoteCount(folderCount, false)} ${folderCount === 1 ? "folder" : "folders"}`,
    );
  }
  if (noteCount > 0) {
    parts.push(`${formatNoteCount(noteCount, false)} ${noteCount === 1 ? "note" : "notes"}`);
  }
  return parts.join(", ");
}
