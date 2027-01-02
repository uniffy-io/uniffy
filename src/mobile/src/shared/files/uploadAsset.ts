import { filesApi } from "@shared/files/filesApi";
import { AccessMode } from "@uniffy/proto/common/v1/common_pb";

export interface UploadFileArgs {
  uri: string;
  filename: string;
  mimeType: string;
  size: number;
  folderId?: string;
}

const CHUNK_MAX_ATTEMPTS = 3;
const CHUNK_RETRY_BASE_MS = 1000;

type FileHandle = { readBytes(length: number): Uint8Array<ArrayBuffer>; close(): void };

type FileModule = {
  File: new (uri: string) => { exists: boolean; size: number; open(): FileHandle };
};

// expo-file-system is a native module; a dev client built before it was added
// lacks it. The caller falls back to buffering the whole asset in memory.
function loadFileModule(): FileModule | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require("expo-file-system") as FileModule;
  } catch {
    return null;
  }
}

// A chunk is idempotent server-side (keyed by uploadId + chunkNumber), so a
// transient LTE drop retries the chunk instead of failing the whole upload.
async function uploadChunkWithRetry(
  request: Parameters<typeof filesApi.uploadChunk>[0],
  signal?: AbortSignal,
) {
  let retryDelayMs = CHUNK_RETRY_BASE_MS;
  for (let attempt = 1; ; attempt++) {
    try {
      return await filesApi.uploadChunk(request, { signal });
    } catch (err) {
      if (signal?.aborted || attempt >= CHUNK_MAX_ATTEMPTS) throw err;
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      retryDelayMs *= 2;
    }
  }
}

/**
 * Chunked upload of a local asset. Returns the completed File row. Reads each
 * chunk from disk when possible - buffering a phone video recording whole would
 * OOM the app - and falls back to buffering for non-file URIs.
 */
export async function uploadAsset(
  organizationId: string,
  args: UploadFileArgs,
  onProgress?: (percent: number) => void,
  signal?: AbortSignal,
) {
  const fs = args.uri.startsWith("file://") ? loadFileModule() : null;
  const source = fs ? new fs.File(args.uri) : null;

  let totalSize: number;
  let handle: FileHandle | null = null;
  let buffered: Uint8Array<ArrayBuffer> | null = null;
  if (source && source.exists && source.size > 0) {
    totalSize = source.size;
    handle = source.open();
  } else {
    // Not an RPC: reads the picker's local file:// URI into memory.
    // eslint-disable-next-line no-restricted-globals
    const fileResponse = await fetch(args.uri);
    buffered = new Uint8Array(await fileResponse.arrayBuffer());
    totalSize = buffered.length;
  }

  try {
    const { uploadId, chunkSize, totalChunks } = await filesApi.initiateUpload(
      {
        organizationId,
        filename: args.filename,
        mimeType: args.mimeType,
        totalSize: BigInt(totalSize),
        folderId: args.folderId,
        accessMode: AccessMode.OWNER_ONLY,
      },
      { signal },
    );
    const size = Number(chunkSize);
    for (let i = 0; i < Number(totalChunks); i++) {
      if (signal?.aborted) throw new Error("Upload cancelled");
      const want = Math.min(size, totalSize - i * size);
      const data =
        handle?.readBytes(want) ??
        buffered?.subarray(i * size, i * size + want) ??
        new Uint8Array();
      if (data.length !== want) {
        throw new Error("Asset changed size during upload");
      }
      await uploadChunkWithRetry(
        { uploadId, chunkNumber: i + 1, data, isLast: i === Number(totalChunks) - 1 },
        signal,
      );
      onProgress?.(Math.round(((i + 1) / Number(totalChunks)) * 100));
    }
    return await filesApi.completeUpload({ uploadId }, { signal });
  } finally {
    handle?.close();
  }
}
