import { createAsyncThunk } from "@reduxjs/toolkit";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { filesApi } from "@/features/files/api/filesApi";
import { removeCachedBlob } from "@/features/files/components/viewer/hooks/blobCache";
import { bulkUpsertTags, tagToPlain } from "@/features/tags";
import type { RootState } from "@/app/store";
import {
  type File,
  FileSortField,
  type FileVersion,
  FileViewScope,
} from "@uniffy/proto/files/v1/files_pb";
import type { AccessMode } from "@uniffy/proto/common/v1/common_pb";
import {
  FILE_LIST_MAX_PAGE_SIZE,
  FILE_LIST_PAGE_SIZE,
  fileListKey,
  listFilesRequest,
  MAX_CACHED_FILES,
  type FileListParams,
} from "@/features/files/store/fileLists";

// One listing covers this many folders, the most `ListFiles` takes in `folder_ids`.
export const FOLDERS_PER_LISTING = 100;
// Listings of a very large subtree run side by side, a few at a time so the archive does not
// wait on one round trip after another and does not flood the server either.
const FOLDER_LISTING_CONCURRENCY = 4;

const getOrganizationId = (state: RootState): string => {
  const orgId = state.auth.currentOrganizationId;
  if (!orgId) {
    throw new Error("No organization selected");
  }
  return orgId;
};

export const fileToPlain = (file: File) => ({
  id: file.id,
  urn: file.urn,
  organizationId: file.organizationId,
  ownerId: file.ownerId,
  accessMode: file.accessMode,
  baselineRole: file.baselineRole ?? null,
  userRole: file.userRole,
  filename: file.filename,
  originalFilename: file.originalFilename,
  mimeType: file.mimeType,
  sizeBytes: typeof file.sizeBytes === "bigint" ? Number(file.sizeBytes) : file.sizeBytes,
  folderId: file.folderId,
  tagIds: file.tags.map((tag) => tag.id),
  description: file.description,
  version: file.version,
  extractionStatus: file.extractionStatus,
  transcodeStatus: file.transcodeStatus,
  playbackStatus: file.playbackStatus,
  isDeleted: file.isDeleted,
  createdAt: file.createdAt
    ? {
        seconds:
          typeof file.createdAt.seconds === "bigint"
            ? Number(file.createdAt.seconds)
            : file.createdAt.seconds,
        nanos:
          typeof file.createdAt.nanos === "bigint"
            ? Number(file.createdAt.nanos)
            : file.createdAt.nanos,
      }
    : undefined,
  updatedAt: file.updatedAt
    ? {
        seconds:
          typeof file.updatedAt.seconds === "bigint"
            ? Number(file.updatedAt.seconds)
            : file.updatedAt.seconds,
        nanos:
          typeof file.updatedAt.nanos === "bigint"
            ? Number(file.updatedAt.nanos)
            : file.updatedAt.nanos,
      }
    : undefined,
  deletedAt: file.deletedAt
    ? {
        seconds:
          typeof file.deletedAt.seconds === "bigint"
            ? Number(file.deletedAt.seconds)
            : file.deletedAt.seconds,
        nanos:
          typeof file.deletedAt.nanos === "bigint"
            ? Number(file.deletedAt.nanos)
            : file.deletedAt.nanos,
      }
    : undefined,
  groupIds: [...file.groupIds],
  ownerInfo: file.ownerInfo
    ? {
        id: file.ownerInfo.id,
        name: file.ownerInfo.name,
        email: file.ownerInfo.email,
      }
    : undefined,
  metadata: file.metadata
    ? {
        hasThumbnail: file.metadata.hasThumbnail,
        width: file.metadata.width,
        height: file.metadata.height,
        format: file.metadata.format,
        colorMode: file.metadata.colorMode,
        durationSeconds: file.metadata.durationSeconds,
        pageCount: file.metadata.pageCount,
        bitrate: file.metadata.bitrate,
        sampleRate: file.metadata.sampleRate,
        channels: file.metadata.channels,
        exif: { ...file.metadata.exif },
        error: file.metadata.error,
      }
    : undefined,
});

export type SerializedFile = ReturnType<typeof fileToPlain>;

export const hydrateFileTags = (file: File, dispatch: (action: unknown) => void): void => {
  if (!file.tags.length) return;
  dispatch(bulkUpsertTags(file.tags.map(tagToPlain)));
};

export interface FilesPage {
  files: SerializedFile[];
  nextCursor: string | null;
  /** Set on the first page only; cursor pages leave the first count standing. */
  totalCount: number | null;
  totalCountCapped: boolean;
  /** Epoch ms the page arrived; the list counts as fresh from then. */
  fetchedAt: number;
}

/**
 * First page of a list without `cursor`, the page after `cursor` otherwise. `depth` makes a first
 * page walk on until it holds that many rows, so a refresh replaces every loaded row at once and
 * the rows on screen keep their place.
 */
export const fetchFilesPage = createAsyncThunk<
  FilesPage,
  { params: FileListParams; cursor?: string; pageSize?: number; depth?: number },
  { state: RootState; rejectValue: string }
>(
  "files/fetchFilesPage",
  async (
    { params, cursor, pageSize, depth },
    { dispatch, getState, rejectWithValue, requestId, signal },
  ) => {
    try {
      const organizationId = getOrganizationId(getState());
      const key = fileListKey(params);
      const basePageSize = pageSize ?? FILE_LIST_PAGE_SIZE;
      const wanted = cursor === undefined ? Math.min(depth ?? 0, MAX_CACHED_FILES) : 0;
      const files: File[] = [];
      let pageCursor = cursor;
      let totalCount: number | undefined;
      let totalCountCapped = false;
      do {
        const size =
          wanted > 0
            ? Math.min(Math.max(wanted - files.length, basePageSize), FILE_LIST_MAX_PAGE_SIZE)
            : basePageSize;
        const response = await filesApi.listFiles(
          listFilesRequest(organizationId, params, { cursor: pageCursor, pageSize: size }),
        );
        files.push(...response.files);
        if (totalCount === undefined && response.totalCount !== undefined) {
          totalCount = response.totalCount;
          totalCountCapped = response.totalCountCapped;
        }
        pageCursor = response.nextCursor || undefined;
        // A newer request for the list, or a session reset, makes the rest of the walk moot.
      } while (
        pageCursor &&
        files.length < wanted &&
        !signal.aborted &&
        getState().files.lists[key]?.requestId === requestId
      );

      const upserts = files.flatMap((file) => file.tags).map(tagToPlain);
      if (upserts.length > 0) {
        dispatch(bulkUpsertTags(upserts));
      }

      return {
        files: files.map(fileToPlain),
        nextCursor: pageCursor ?? null,
        totalCount: totalCount ?? null,
        totalCountCapped,
        fetchedAt: Date.now(),
      };
    } catch (error) {
      return rejectWithValue(error instanceof Error ? error.message : "Failed to fetch files");
    }
  },
  {
    // A cursor continues only the chain it came from, one page at a time.
    condition: ({ params, cursor }, { getState }) => {
      if (cursor === undefined) return true;
      const list = getState().files.lists[fileListKey(params)];
      return (
        !!list &&
        list.nextCursor === cursor &&
        list.status !== "loading" &&
        list.status !== "loadingMore"
      );
    },
  },
);

export interface FolderFileEntry {
  id: string;
  filename: string;
  folderId?: string;
}

/** Every file in the given folders, for archive downloads. Rows stay out of the cache. */
export const listFolderFiles = createAsyncThunk<
  FolderFileEntry[],
  string[],
  { state: RootState; rejectValue: string }
>("files/listFolderFiles", async (folderIds, { getState, rejectWithValue, signal }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const folders = [...new Set(folderIds)];
    const chunks: string[][] = [];
    for (let start = 0; start < folders.length; start += FOLDERS_PER_LISTING) {
      chunks.push(folders.slice(start, start + FOLDERS_PER_LISTING));
    }

    const byFolder = new Map<string, FolderFileEntry[]>();
    const listChunk = async (chunk: string[]) => {
      // Each page's cursor comes from the page before it, so one listing walks sequentially.
      let cursor: string | undefined;
      do {
        const response = await filesApi.listFiles({
          organizationId,
          folderIds: chunk,
          cursor,
          pageSize: FILE_LIST_MAX_PAGE_SIZE,
          viewScope: FileViewScope.ALL,
          sortField: FileSortField.CREATED_AT,
          sortOrder: "asc",
          skipTotalCount: true,
        });
        for (const file of response.files) {
          const folderId = file.folderId ?? "";
          const entries = byFolder.get(folderId) ?? [];
          entries.push({ id: file.id, filename: file.filename, folderId: file.folderId });
          byFolder.set(folderId, entries);
        }
        cursor = response.nextCursor || undefined;
      } while (cursor && !signal.aborted);
    };

    let nextIndex = 0;
    const worker = async () => {
      while (nextIndex < chunks.length && !signal.aborted) {
        await listChunk(chunks[nextIndex++]);
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(FOLDER_LISTING_CONCURRENCY, chunks.length) }, worker),
    );
    // Folder order, not arrival order, so the archive lists the same way every time.
    return folders.flatMap((folderId) => byFolder.get(folderId) ?? []);
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to list folder files");
  }
});

/**
 * Files updated in each of the given days, over every file the caller can see. Resolves null on
 * failure instead of rejecting: the dashboard chart degrades quietly rather than toasting.
 */
export const fetchFileActivity = createAsyncThunk<number[] | null, Date[], { state: RootState }>(
  "files/fetchActivity",
  async (dayStarts, { getState }) => {
    try {
      const response = await filesApi.getFileActivity({
        organizationId: getOrganizationId(getState()),
        dayStarts: dayStarts.map(timestampFromDate),
      });
      return response.counts;
    } catch {
      return null;
    }
  },
);

export const fetchFile = createAsyncThunk<
  SerializedFile,
  string,
  { state: RootState; rejectValue: string }
>("files/fetchFile", async (fileId, { dispatch, getState, rejectWithValue }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await filesApi.getFile({
      fileId,
      organizationId,
    });
    if (!response.file) {
      return rejectWithValue("File not found");
    }
    hydrateFileTags(response.file, dispatch);
    return fileToPlain(response.file);
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to fetch file");
  }
});

/** `tagIds` is the replacement set of manual tag ids; `undefined` leaves them untouched, `[]` clears every assignment. */
export const updateFile = createAsyncThunk<
  SerializedFile,
  {
    fileId: string;
    filename?: string;
    tagIds?: string[];
    description?: string;
  },
  { state: RootState; rejectValue: string }
>("files/updateFile", async (params, { dispatch, getState, rejectWithValue }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await filesApi.updateFile({
      fileId: params.fileId,
      organizationId,
      filename: params.filename,
      tagIds: params.tagIds !== undefined ? { ids: params.tagIds } : undefined,
      description: params.description,
    });
    if (!response.file) {
      return rejectWithValue("Failed to update file");
    }
    hydrateFileTags(response.file, dispatch);
    return fileToPlain(response.file);
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to update file");
  }
});

export const deleteFile = createAsyncThunk<
  { fileId: string; permanent: boolean },
  { fileId: string; permanent?: boolean },
  { state: RootState; rejectValue: string }
>("files/deleteFile", async (params, { getState, rejectWithValue }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await filesApi.deleteFile({
      fileId: params.fileId,
      organizationId,
      permanent: params.permanent ?? false,
    });
    if (!response.success) {
      return rejectWithValue(response.message || "Failed to delete file");
    }
    return { fileId: params.fileId, permanent: params.permanent ?? false };
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to delete file");
  }
});

export const restoreFile = createAsyncThunk<
  SerializedFile,
  string,
  { state: RootState; rejectValue: string }
>("files/restoreFile", async (fileId, { dispatch, getState, rejectWithValue }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await filesApi.restoreFile({
      fileId,
      organizationId,
    });
    if (!response.file) {
      return rejectWithValue("Failed to restore file");
    }
    hydrateFileTags(response.file, dispatch);
    return fileToPlain(response.file);
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to restore file");
  }
});

export const fileVersionToPlain = (version: FileVersion) => ({
  id: version.id,
  fileId: version.fileId,
  versionNumber: version.versionNumber,
  sizeBytes: typeof version.sizeBytes === "bigint" ? Number(version.sizeBytes) : version.sizeBytes,
  uploadedBy: version.uploadedBy,
  createdAt: version.createdAt
    ? {
        seconds:
          typeof version.createdAt.seconds === "bigint"
            ? Number(version.createdAt.seconds)
            : version.createdAt.seconds,
        nanos:
          typeof version.createdAt.nanos === "bigint"
            ? Number(version.createdAt.nanos)
            : version.createdAt.nanos,
      }
    : undefined,
});

export type SerializedFileVersion = ReturnType<typeof fileVersionToPlain>;

export const fetchFileVersions = createAsyncThunk<
  { fileId: string; versions: SerializedFileVersion[] },
  string,
  { state: RootState; rejectValue: string }
>("files/fetchFileVersions", async (fileId, { getState, rejectWithValue }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await filesApi.listFileVersions({ fileId, organizationId });
    return { fileId, versions: response.versions.map(fileVersionToPlain) };
  } catch (error) {
    return rejectWithValue(
      error instanceof Error ? error.message : "Failed to fetch file versions",
    );
  }
});

export const restoreFileVersion = createAsyncThunk<
  SerializedFile,
  { fileId: string; versionId: string },
  { state: RootState; rejectValue: string }
>("files/restoreFileVersion", async (params, { dispatch, getState, rejectWithValue }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await filesApi.restoreFileVersion({
      fileId: params.fileId,
      organizationId,
      versionId: params.versionId,
    });
    if (!response.file) {
      return rejectWithValue("Failed to restore version");
    }
    // The current-version cache entry now holds superseded bytes.
    removeCachedBlob(params.fileId);
    hydrateFileTags(response.file, dispatch);
    void dispatch(fetchFileVersions(params.fileId));
    return fileToPlain(response.file);
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to restore version");
  }
});

export const moveItems = createAsyncThunk<
  {
    success: boolean;
    message: string;
    filesMoved: number;
    foldersMoved: number;
  },
  {
    fileIds?: string[];
    folderIds?: string[];
    targetFolderId?: string | null;
    targetAccessMode?: AccessMode;
  },
  { state: RootState; rejectValue: string }
>("files/moveItems", async (params, { getState, rejectWithValue }) => {
  try {
    const organizationId = getOrganizationId(getState());

    const response = await filesApi.moveItems({
      organizationId,
      fileIds: params.fileIds ?? [],
      folderIds: params.folderIds ?? [],
      targetFolderId: params.targetFolderId ?? undefined,
      targetAccessMode: params.targetAccessMode,
    });

    return {
      success: response.success,
      message: response.message,
      filesMoved: response.filesMoved,
      foldersMoved: response.foldersMoved,
    };
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to move items");
  }
});
