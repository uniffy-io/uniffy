import type { MessageInitShape } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import {
  FileSortField,
  FileViewScope,
  type FilterCriteriaSchema,
  type ListFilesRequestSchema,
} from "@uniffy/proto/files/v1/files_pb";
import { bucketForContent } from "@/shared/utils/contentRoles";
import type { SerializedFile } from "@/features/files/store/filesThunks";
import type { SerializedFilterCriteria } from "@/features/files/store/savedFiltersSlice";

export type FilesSortBy = "filename" | "updated_at" | "created_at" | "size_bytes";
export type FilesSortOrder = "asc" | "desc";
export type FilesViewScope = "all" | "personal" | "shared" | "organization";

/** One server listing. Equal params share one list, so the key is derived from them. */
export interface FileListParams {
  /** null = root, "all" = every folder. */
  folderId: string | null;
  viewScope: FilesViewScope;
  sortBy: FilesSortBy;
  sortOrder: FilesSortOrder;
  filter: SerializedFilterCriteria | null;
}

export interface FileList {
  params: FileListParams;
  ids: string[];
  nextCursor: string | null;
  /** Every match on the server, counted with the first page. */
  totalCount: number | null;
  /** The server stopped counting at its cap, so `totalCount` is a lower bound. */
  totalCountCapped: boolean;
  status: "loading" | "loadingMore" | "succeeded" | "failed";
  error: string | null;
  /** Which request failed, so a retry repeats that one and not the other. */
  failedPage: "first" | "next" | null;
  /** Epoch ms of the last entry, exit or successful page; an idle list refetches on re-entry. */
  lastAccessed: number;
  /** A change may have added rows the loaded pages cannot place; the first page refetches on next use. */
  invalidated: boolean;
  /** Only the response to this request may write the list; anything older is stale. */
  requestId: string | null;
  /** First row shown when the list was last left; a fresh list opens there again. */
  scrollIndex: number;
}

export const FILE_LIST_PAGE_SIZE = 100;
/** The largest page the server returns. */
export const FILE_LIST_MAX_PAGE_SIZE = 200;
export const FILE_LIST_IDLE_MS = 10 * 60 * 1000;
export const MAX_CACHED_FILES = 5000;
/** The server refuses a listing whose filter goes past these, so a saved filter must stay within them. */
export const MAX_FILTER_TAGS = 20;
export const MAX_FILTER_VALUES = 100;

const INVALID_ARGUMENT = /\[invalid_argument\]/i;

/** The dashboard's recent files: one page across every folder, newest first. */
export const RECENT_FILES_LIST: FileListParams = {
  folderId: "all",
  viewScope: "all",
  sortBy: "updated_at",
  sortOrder: "desc",
  filter: null,
};
export const RECENT_FILES_PAGE_SIZE = 50;

const SORT_FIELDS: Record<FilesSortBy, FileSortField> = {
  updated_at: FileSortField.UPDATED_AT,
  created_at: FileSortField.CREATED_AT,
  filename: FileSortField.FILENAME,
  size_bytes: FileSortField.SIZE,
};

const VIEW_SCOPES: Record<FilesViewScope, FileViewScope> = {
  all: FileViewScope.ALL,
  personal: FileViewScope.PERSONAL,
  shared: FileViewScope.SHARED,
  organization: FileViewScope.ORGANIZATION,
};

function distinctSorted(values: string[] | undefined, lowerCase = false): string[] {
  const set = new Set((values ?? []).map((value) => (lowerCase ? value.toLowerCase() : value)));
  return [...set].sort();
}

function isoInstant(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? undefined : new Date(time).toISOString();
}

/** Drops empty fields and orders values the way the server compares them, so equal filters share one list. */
export function normalizeFilterCriteria(
  criteria: SerializedFilterCriteria,
): SerializedFilterCriteria {
  const normalized: SerializedFilterCriteria = {};
  // The server matches extensions case-insensitively.
  const extensions = distinctSorted(criteria.extensions, true);
  const mimeCategories = distinctSorted(criteria.mimeCategories);
  const ownerIds = distinctSorted(criteria.ownerIds);
  const tagIds = distinctSorted(criteria.tagIds);
  if (extensions.length) normalized.extensions = extensions;
  if (mimeCategories.length) normalized.mimeCategories = mimeCategories;
  if (ownerIds.length) normalized.ownerIds = ownerIds;
  if (tagIds.length) normalized.tagIds = tagIds;
  if (criteria.sizeMinBytes !== undefined) normalized.sizeMinBytes = criteria.sizeMinBytes;
  if (criteria.sizeMaxBytes !== undefined) normalized.sizeMaxBytes = criteria.sizeMaxBytes;
  const createdAfter = isoInstant(criteria.createdAfter);
  const createdBefore = isoInstant(criteria.createdBefore);
  if (createdAfter) normalized.createdAfter = createdAfter;
  if (createdBefore) normalized.createdBefore = createdBefore;
  return normalized;
}

/** Why the server would refuse a listing under `criteria`, or null when the filter fits. */
export function filterCriteriaLimitError(criteria: SerializedFilterCriteria): string | null {
  const normalized = normalizeFilterCriteria(criteria);
  if ((normalized.tagIds?.length ?? 0) > MAX_FILTER_TAGS) {
    return `A filter can use at most ${MAX_FILTER_TAGS} tags`;
  }
  const valueLists = [normalized.extensions, normalized.mimeCategories, normalized.ownerIds];
  if (valueLists.some((values) => (values?.length ?? 0) > MAX_FILTER_VALUES)) {
    return `A filter can list at most ${MAX_FILTER_VALUES} extensions, file types or owners`;
  }
  return null;
}

export function fileListKey(params: FileListParams): string {
  const filter = params.filter ? JSON.stringify(normalizeFilterCriteria(params.filter)) : "";
  return [
    params.folderId ?? "root",
    params.viewScope,
    params.sortBy,
    params.sortOrder,
    filter,
  ].join("|");
}

export function filterCriteriaToProto(
  criteria: SerializedFilterCriteria,
): MessageInitShape<typeof FilterCriteriaSchema> {
  const normalized = normalizeFilterCriteria(criteria);
  return {
    extensions: normalized.extensions ?? [],
    mimeCategories: normalized.mimeCategories ?? [],
    ownerIds: normalized.ownerIds ?? [],
    tagIds: normalized.tagIds ?? [],
    sizeMinBytes:
      normalized.sizeMinBytes !== undefined
        ? BigInt(Math.round(normalized.sizeMinBytes))
        : undefined,
    sizeMaxBytes:
      normalized.sizeMaxBytes !== undefined
        ? BigInt(Math.round(normalized.sizeMaxBytes))
        : undefined,
    createdAfter: normalized.createdAfter
      ? timestampFromDate(new Date(normalized.createdAfter))
      : undefined,
    createdBefore: normalized.createdBefore
      ? timestampFromDate(new Date(normalized.createdBefore))
      : undefined,
  };
}

export function listFilesRequest(
  organizationId: string,
  params: FileListParams,
  page: { cursor?: string; pageSize: number },
): MessageInitShape<typeof ListFilesRequestSchema> {
  return {
    organizationId,
    folderId: params.folderId ?? undefined,
    viewScope: VIEW_SCOPES[params.viewScope],
    sortField: SORT_FIELDS[params.sortBy],
    sortOrder: params.sortOrder,
    filter: params.filter ? filterCriteriaToProto(params.filter) : undefined,
    cursor: page.cursor,
    pageSize: page.pageSize,
  };
}

/** A list in flight counts as fresh, so a repeated entry does not race its own first page. */
export function listIsFresh(list: FileList | undefined, now: number): boolean {
  if (!list) return false;
  if (list.status === "loading") return true;
  return (
    !list.invalidated && list.status !== "failed" && now - list.lastAccessed <= FILE_LIST_IDLE_MS
  );
}

/** The server refused the request itself, so a retry repeats the refusal; only another filter or folder helps. */
export function listRequestRefused(list: FileList | undefined): boolean {
  return list?.status === "failed" && !!list.error && INVALID_ARGUMENT.test(list.error);
}

/** A list about to be replaced by a new first page opens at the top; its old rows mean nothing there. */
export function restoredScrollIndex(list: FileList | undefined, now: number): number {
  if (!list || list.status === "loading" || !listIsFresh(list, now)) return 0;
  return Math.max(0, Math.min(list.scrollIndex, list.ids.length - 1));
}

/**
 * Where a file that just appeared goes in a loaded list. Only the folder, the scope and, for a
 * brand new file, a date sort settle it on the client; anything else waits for the server.
 */
export function placementInList(
  list: FileList,
  file: SerializedFile,
  userId: string | null,
  newest: boolean,
): "none" | "head" | "tail" | "refetch" {
  const { params } = list;
  if (list.ids.includes(file.id)) return "none";
  if (params.folderId !== "all" && params.folderId !== (file.folderId || null)) return "none";
  if (params.filter) return "refetch";
  if (params.viewScope !== "all") {
    if (!userId) return "refetch";
    const bucket = bucketForContent({
      ownerId: file.ownerId,
      accessMode: file.accessMode,
      currentUserId: userId,
    });
    if (bucket !== params.viewScope) return "none";
  }
  if (!newest || (params.sortBy !== "updated_at" && params.sortBy !== "created_at")) {
    return "refetch";
  }
  if (params.sortOrder === "desc") return "head";
  // Ascending, a newest file sorts last; a later page brings it when one is still to come.
  return list.nextCursor ? "none" : "tail";
}

/** The part of the files state that holds cached rows and the lists over them. */
export interface FileCacheState {
  filesById: Record<string, SerializedFile>;
  lists: Record<string, FileList>;
  activeListKey: string | null;
  currentFileId: string | null;
  selectedFileIds: string[];
  /** Recency stamp per cached row, from `touchClock`; eviction drops the lowest first. */
  lastTouched: Record<string, number>;
  touchClock: number;
}

/** `keepListKey` names the list these rows are written into, so making room never drops it. */
export function cacheFiles(
  state: FileCacheState,
  files: SerializedFile[],
  keepListKey?: string,
): void {
  for (const file of files) {
    state.filesById[file.id] = file;
    state.touchClock += 1;
    state.lastTouched[file.id] = state.touchClock;
  }
  evictFiles(state, MAX_CACHED_FILES, keepListKey ? [keepListKey] : []);
}

function timestampMs(value: SerializedFile["updatedAt"]): number {
  return value ? value.seconds * 1000 + Math.floor(value.nanos / 1e6) : 0;
}

const SORT_VALUE: Record<FilesSortBy, (file: SerializedFile) => string | number> = {
  filename: (file) => file.filename.toLowerCase(),
  updated_at: (file) => timestampMs(file.updatedAt),
  created_at: (file) => timestampMs(file.createdAt),
  size_bytes: (file) => file.sizeBytes,
};

/** Every field of a row a saved filter reads. */
function filteredFields(file: SerializedFile): string {
  return JSON.stringify([
    file.filename.toLowerCase(),
    file.mimeType,
    file.sizeBytes,
    file.ownerId,
    timestampMs(file.createdAt),
    [...file.tagIds].sort(),
  ]);
}

/**
 * A known row changed in place (rename, tags, a new version). Each list that could hold it goes
 * stale when the value it sorts on changed or, under a filter, when a field the filter reads
 * changed, so the server places the row again on next use. Without the old row every such list
 * goes stale.
 */
export function invalidateListsForEdit(
  state: FileCacheState,
  before: SerializedFile | undefined,
  after: SerializedFile,
): void {
  for (const list of Object.values(state.lists)) {
    const { params } = list;
    const inFolder = params.folderId === "all" || params.folderId === (after.folderId || null);
    if (!inFolder && !list.ids.includes(after.id)) continue;
    const sortValue = SORT_VALUE[params.sortBy];
    const sortMoved = !before || sortValue(before) !== sortValue(after);
    const filterMoved =
      params.filter !== null && (!before || filteredFields(before) !== filteredFields(after));
    if (sortMoved || filterMoved) list.invalidated = true;
  }
}

/** Rows of these folders changed in bulk; lists that can show them go stale. */
export function invalidateFolderLists(state: FileCacheState, folderIds: readonly string[]): void {
  const folders = new Set(folderIds);
  for (const list of Object.values(state.lists)) {
    const { folderId } = list.params;
    if (folderId === "all" || (folderId !== null && folders.has(folderId))) {
      list.invalidated = true;
    }
  }
}

export function removeFromLists(state: FileCacheState, fileId: string): void {
  for (const list of Object.values(state.lists)) {
    const index = list.ids.indexOf(fileId);
    if (index === -1) continue;
    list.ids.splice(index, 1);
    if (list.totalCount !== null && !list.totalCountCapped) {
      list.totalCount = Math.max(0, list.totalCount - 1);
    }
  }
}

export function dropFile(state: FileCacheState, fileId: string): void {
  delete state.filesById[fileId];
  delete state.lastTouched[fileId];
  removeFromLists(state, fileId);
}

export function placeFile(
  state: FileCacheState,
  file: SerializedFile,
  userId: string | null,
  newest: boolean,
): void {
  for (const list of Object.values(state.lists)) {
    const placement = placementInList(list, file, userId, newest);
    if (placement === "none") continue;
    if (placement === "refetch") {
      list.invalidated = true;
      continue;
    }
    if (placement === "head") list.ids.unshift(file.id);
    else list.ids.push(file.id);
    if (list.totalCount !== null && !list.totalCountCapped) list.totalCount += 1;
  }
  cacheFiles(state, [file]);
}

/**
 * Keeps at most `limit` cached rows. Rows no list references go first, oldest first; when that is
 * not enough, the least recently used list goes, with its ids. The active list, `keepListKeys`, a
 * list with a request in flight, the open file and the selection are never evicted, so a response
 * always finds the list it was asked for.
 */
export function evictFiles(
  state: FileCacheState,
  limit = MAX_CACHED_FILES,
  keepListKeys: readonly string[] = [],
): void {
  let size = Object.keys(state.filesById).length;
  if (size <= limit) return;

  const keptLists = new Set(keepListKeys);
  if (state.activeListKey) keptLists.add(state.activeListKey);
  const pinned = new Set(state.selectedFileIds);
  if (state.currentFileId) pinned.add(state.currentFileId);
  for (const key of keptLists) {
    for (const id of state.lists[key]?.ids ?? []) pinned.add(id);
  }

  const evictableLists = Object.keys(state.lists)
    .filter((key) => !keptLists.has(key) && state.lists[key].requestId === null)
    .sort((a, b) => state.lists[a].lastAccessed - state.lists[b].lastAccessed);

  for (;;) {
    const referenced = new Set<string>();
    for (const list of Object.values(state.lists)) {
      for (const id of list.ids) referenced.add(id);
    }
    const candidates = Object.keys(state.filesById)
      .filter((id) => !pinned.has(id) && !referenced.has(id))
      .sort((a, b) => (state.lastTouched[a] ?? 0) - (state.lastTouched[b] ?? 0));
    for (const id of candidates) {
      if (size <= limit) return;
      delete state.filesById[id];
      delete state.lastTouched[id];
      size -= 1;
    }
    if (size <= limit) return;
    const victim = evictableLists.shift();
    if (victim === undefined) return;
    delete state.lists[victim];
  }
}
