import type { NodeType } from "@uniffy/proto/notes/v1/notes_pb";
import type { NoteIcon } from "@/features/notes/utils/noteIconConstants";
import {
  TREE_SECTIONS,
  compareTreeEntries,
  isTreeSection,
  nodeTypeToTreeType,
  sectionForNote,
  type TreeNodeType,
  type TreeSection,
} from "@/features/notes/utils/notesTreeUtils";

/** One loaded row of the sidebar tree. Rows sit in exactly one branch: a section's roots or a
 * folder's children, named by `parentKey`. */
export interface TreeNode {
  id: string;
  title: string;
  type: TreeNodeType;
  icon?: NoteIcon;
  accessMode: number;
  ownerId: string;
  parentId: string | null;
  section: TreeSection;
  parentKey: string;
  hasChildren: boolean;
  /** Placed by this tab and not yet confirmed by a listing page. */
  local: boolean;
}

export type BranchStatus = "idle" | "loading" | "loaded" | "error";

/** The loaded children of a section (keyed by section id) or of a folder (keyed by its id). */
export interface TreeBranch {
  childIds: string[];
  nextCursor: string | null;
  status: BranchStatus;
  stale: boolean;
}

export interface TrashItem {
  id: string;
  title: string;
  type: TreeNodeType;
  icon?: NoteIcon;
}

export interface TrashListing {
  ids: string[];
  items: Record<string, TrashItem>;
  nextCursor: string | null;
  status: BranchStatus;
  stale: boolean;
  totalCount: number | null;
  countsCapped: boolean;
}

export interface TreeModel {
  /** The account the loaded rows were placed for; sections depend on it. */
  viewerId: string | null;
  nodes: Record<string, TreeNode>;
  branches: Record<string, TreeBranch>;
  trash: TrashListing;
}

/** A note as the tree needs it. `hasChildren` is unknown unless a listing reported it. */
export interface TreeRow {
  id: string;
  title: string;
  nodeType: NodeType;
  icon?: NoteIcon;
  accessMode: number;
  ownerId: string;
  parentId?: string | null;
  hasChildren?: boolean;
}

/** Whether a note's parent is a live note of its section the viewer can see. */
export type ParentVisibility = "visible" | "hidden" | "unknown";

export const MAX_CONCURRENT_BRANCH_LOADS = 4;

export function emptyTrash(): TrashListing {
  return {
    ids: [],
    items: {},
    nextCursor: null,
    status: "idle",
    stale: false,
    totalCount: null,
    countsCapped: false,
  };
}

export function emptyTreeModel(): TreeModel {
  return { viewerId: null, nodes: {}, branches: {}, trash: emptyTrash() };
}

function ensureBranch(model: TreeModel, key: string): TreeBranch {
  let branch = model.branches[key];
  if (!branch) {
    branch = { childIds: [], nextCursor: null, status: "idle", stale: false };
    model.branches[key] = branch;
  }
  return branch;
}

function sortIds(model: TreeModel, ids: string[]): string[] {
  return ids.sort((a, b) => compareTreeEntries(model.nodes[a], model.nodes[b]));
}

function toNode(
  row: TreeRow,
  section: TreeSection,
  parentKey: string,
  local: boolean,
  existing: TreeNode | undefined,
): TreeNode {
  const type = nodeTypeToTreeType(row.nodeType);
  return {
    id: row.id,
    title: row.title,
    type,
    icon: row.icon,
    accessMode: row.accessMode,
    ownerId: row.ownerId,
    parentId: row.parentId || null,
    section,
    parentKey,
    hasChildren: row.hasChildren ?? existing?.hasChildren ?? type === "folder",
    local,
  };
}

/** Takes a row out of the branch it sits in; a complete branch left empty has no children. */
function detach(model: TreeModel, id: string): void {
  const node = model.nodes[id];
  if (!node) return;
  const branch = model.branches[node.parentKey];
  if (!branch) return;
  branch.childIds = branch.childIds.filter((childId) => childId !== id);
  const parent = model.nodes[node.parentKey];
  if (parent && branch.status === "loaded" && !branch.nextCursor && branch.childIds.length === 0) {
    parent.hasChildren = false;
  }
}

function insert(model: TreeModel, key: string, id: string): void {
  const branch = ensureBranch(model, key);
  model.nodes[id].parentKey = key;
  if (!branch.childIds.includes(id)) {
    branch.childIds.push(id);
    branch.childIds = sortIds(model, branch.childIds);
  }
  const parent = model.nodes[key];
  if (parent) parent.hasChildren = true;
}

function dropSubtree(model: TreeModel, id: string): void {
  const branch = model.branches[id];
  if (!branch) return;
  for (const childId of branch.childIds) {
    dropSubtree(model, childId);
    delete model.nodes[childId];
  }
  delete model.branches[id];
}

export function markBranchStale(model: TreeModel, key: string): void {
  const branch = model.branches[key];
  if (!branch) return;
  if (branch.status === "error") branch.status = "idle";
  else if (branch.status !== "idle") branch.stale = true;
}

/** Every loaded listing reloads when next shown; rows stay on screen until it lands. */
export function markTreeStale(model: TreeModel): void {
  for (const key of Object.keys(model.branches)) markBranchStale(model, key);
  markTrashStale(model);
}

export function markTrashStale(model: TreeModel): void {
  const trash = model.trash;
  if (trash.status === "error") trash.status = "idle";
  else if (trash.status !== "idle") trash.stale = true;
}

/** A note left its section: the server lists its children of that section as roots now. */
function releaseChildren(model: TreeModel, node: TreeNode): void {
  const branch = model.branches[node.id];
  const complete = branch?.status === "loaded" && !branch.nextCursor;
  for (const childId of branch?.childIds ?? []) {
    if (model.nodes[childId]) insert(model, node.section, childId);
  }
  if (node.hasChildren && !complete) markBranchStale(model, node.section);
  delete model.branches[node.id];
}

/** Moves roots of the folder's section that name it as parent under it. */
function adoptChildren(model: TreeModel, folder: TreeNode): void {
  const roots = model.branches[folder.section];
  if (!roots) return;
  for (const rootId of [...roots.childIds]) {
    if (rootId !== folder.id && model.nodes[rootId]?.parentId === folder.id) {
      detach(model, rootId);
      insert(model, folder.id, rootId);
    }
  }
}

/**
 * Puts a live note where the server would list it for `viewerId`, or moves it there. A parent the
 * tree has not loaded keeps the row in that parent's branch, which merges it when it loads.
 */
export function placeRow(
  model: TreeModel,
  row: TreeRow,
  viewerId: string,
  parent: ParentVisibility = "unknown",
): void {
  const section = sectionForNote(row, viewerId);
  const existing = model.nodes[row.id];
  const parentId = row.parentId || null;
  const parentNode = parentId ? model.nodes[parentId] : undefined;
  let key: string;
  if (!parentId || parent === "hidden") key = section;
  else if (parentNode) key = parentNode.section === section ? parentId : section;
  else key = parentId;

  if (existing) {
    if (existing.section !== section) {
      releaseChildren(model, existing);
      existing.hasChildren = existing.type === "folder";
    }
    detach(model, row.id);
  }
  const keepConfirmed = existing && !existing.local && existing.parentKey === key;
  model.nodes[row.id] = toNode(row, section, key, !keepConfirmed, existing);
  insert(model, key, row.id);
  if (model.nodes[row.id].type === "folder") adoptChildren(model, model.nodes[row.id]);
}

/** Drops a row the viewer no longer sees live. A trashed folder takes its subtree with it;
 * anything else leaves children it held, which stay visible on their own. */
export function removeRow(model: TreeModel, id: string, withDescendants: boolean): void {
  const node = model.nodes[id];
  if (!node) return;
  if (withDescendants) dropSubtree(model, id);
  else releaseChildren(model, node);
  detach(model, id);
  delete model.nodes[id];
}

/** Updates the title and icon of a loaded row and keeps its branch in order. */
export function renameRow(model: TreeModel, id: string, title: string, icon?: NoteIcon): void {
  const node = model.nodes[id];
  if (!node) return;
  node.title = title;
  if (icon !== undefined) node.icon = icon;
  const branch = model.branches[node.parentKey];
  if (branch) branch.childIds = sortIds(model, branch.childIds);
}

/**
 * Merges a listing page into what a branch holds. Inside the span the page covers the server is
 * authoritative; past it the branch keeps rows this tab placed, and on a later page the rows earlier
 * pages brought. A first page restarts the span from the top.
 */
export function mergeBranchIds(
  existing: readonly string[],
  pageIds: readonly string[],
  options: { firstPage: boolean; hasMore: boolean },
  isLocal: (id: string) => boolean,
  compare: (a: string, b: string) => number,
): string[] {
  const pageSet = new Set(pageIds);
  const first = pageIds[0];
  const last = pageIds[pageIds.length - 1];
  const inSpan = (id: string): boolean => {
    if (pageIds.length === 0) return options.firstPage && !options.hasMore;
    const afterStart = options.firstPage || compare(id, first) >= 0;
    const beforeEnd = !options.hasMore || compare(id, last) <= 0;
    return afterStart && beforeEnd;
  };
  const kept = existing.filter((id) => {
    if (pageSet.has(id)) return false;
    if (isLocal(id)) return !inSpan(id);
    return !options.firstPage;
  });
  return [...kept, ...pageIds].sort(compare);
}

/** Lands one listing page of a branch. Returns false when the branch no longer exists. */
export function mergeBranchPage(
  model: TreeModel,
  key: string,
  rows: readonly TreeRow[],
  page: { firstPage: boolean; nextCursor: string | null },
): boolean {
  const section = isTreeSection(key) ? key : model.nodes[key]?.section;
  if (!section) return false;
  for (const row of rows) {
    const existing = model.nodes[row.id];
    if (existing && existing.parentKey !== key) detach(model, row.id);
    model.nodes[row.id] = toNode(row, section, key, false, existing);
  }
  const branch = ensureBranch(model, key);
  branch.childIds = mergeBranchIds(
    branch.childIds.filter((id) => model.nodes[id] !== undefined),
    rows.map((row) => row.id),
    { firstPage: page.firstPage, hasMore: page.nextCursor !== null },
    (id) => model.nodes[id].local,
    (a, b) => compareTreeEntries(model.nodes[a], model.nodes[b]),
  );
  for (const id of branch.childIds) model.nodes[id].parentKey = key;
  branch.nextCursor = page.nextCursor;
  branch.status = "loaded";
  const parent = model.nodes[key];
  if (parent && branch.childIds.length === 0 && !page.nextCursor) parent.hasChildren = false;
  return true;
}

/** Puts the routed note and its visible ancestors of the same section in the tree and returns
 * the branches to expand to show it, section first. */
export function revealRow(
  model: TreeModel,
  note: TreeRow,
  ancestors: readonly TreeRow[],
  viewerId: string,
): string[] {
  const section = sectionForNote(note, viewerId);
  let start = ancestors.length;
  while (start > 0 && sectionForNote(ancestors[start - 1], viewerId) === section) start -= 1;
  const chain = ancestors.slice(start);
  const expand: string[] = [section];
  let key: string = section;
  chain.forEach((ancestor, index) => {
    const parentId = ancestors[start + index - 1]?.id ?? null;
    const existing = model.nodes[ancestor.id];
    if (!existing || existing.parentKey !== key) {
      placeRow(
        model,
        { ...ancestor, parentId, hasChildren: true },
        viewerId,
        index === 0 ? "hidden" : "visible",
      );
    }
    key = ancestor.id;
    expand.push(ancestor.id);
  });
  const existing = model.nodes[note.id];
  if (!existing || existing.parentKey !== key) {
    placeRow(model, note, viewerId, chain.length === 0 ? "hidden" : "visible");
  }
  if (model.nodes[note.id]?.type === "folder") expand.push(note.id);
  return expand;
}

/**
 * Branches that are on screen and need a listing: expanded sections, and expanded folders reached
 * through expanded folders. A branch whose load failed waits for a refresh.
 */
export function branchesToLoad(
  model: Pick<TreeModel, "nodes" | "branches">,
  expanded: ReadonlySet<string>,
): string[] {
  const out: string[] = [];
  const visit = (key: string) => {
    const branch = model.branches[key];
    if (!branch || branch.status === "idle" || (branch.stale && branch.status === "loaded")) {
      out.push(key);
    }
    for (const id of branch?.childIds ?? []) {
      const node = model.nodes[id];
      if (node?.type !== "folder" || !expanded.has(id)) continue;
      if (!node.hasChildren && !model.branches[id]?.childIds.length) continue;
      visit(id);
    }
  };
  for (const section of TREE_SECTIONS) {
    if (expanded.has(section)) visit(section);
  }
  return out;
}

export function countLoadingBranches(model: Pick<TreeModel, "branches">): number {
  let count = 0;
  for (const branch of Object.values(model.branches)) {
    if (branch.status === "loading") count += 1;
  }
  return count;
}

/** Whether `id` is `ancestorId` or sits anywhere below it in the loaded tree. */
export function isWithin(model: Pick<TreeModel, "nodes">, id: string, ancestorId: string): boolean {
  let current: string | undefined = id;
  for (let depth = 0; current && depth < 256; depth += 1) {
    if (current === ancestorId) return true;
    current = model.nodes[current]?.parentKey;
  }
  return false;
}

export function mergeTrashPage(
  model: TreeModel,
  items: readonly TrashItem[],
  page: {
    firstPage: boolean;
    nextCursor: string | null;
    totalCount?: number;
    countsCapped?: boolean;
  },
): void {
  const trash = model.trash;
  if (page.firstPage) {
    trash.ids = [];
    trash.items = {};
    if (page.totalCount !== undefined) {
      trash.totalCount = page.totalCount;
      trash.countsCapped = page.countsCapped ?? false;
    }
  }
  for (const item of items) {
    if (!trash.items[item.id]) trash.ids.push(item.id);
    trash.items[item.id] = item;
  }
  trash.nextCursor = page.nextCursor;
  trash.status = "loaded";
}

/** A note left the trash, restored or purged. `wasTrashed` counts it when no loaded page
 * listed it. */
export function removeFromTrash(model: TreeModel, id: string, wasTrashed: boolean): void {
  const trash = model.trash;
  const listed = Boolean(trash.items[id]);
  trash.ids = trash.ids.filter((itemId) => itemId !== id);
  delete trash.items[id];
  if (trash.totalCount !== null && !trash.countsCapped && (listed || wasTrashed)) {
    trash.totalCount = Math.max(0, trash.totalCount - 1);
  }
}
