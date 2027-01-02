import { assetAuthHeaders } from "@core/auth/assetAuth";
import {
  buildFileUrl,
  buildMediaUrl,
  buildPlaybackUrl,
  buildThumbnailUrl,
} from "@shared/media/fileUrls";
import type { FileRef, MediaSource } from "@shared/media/mediaSource";

export type MediaRequest = { uri: string; headers?: Record<string, string> };

// Only takes an address built here out of the ids of a file. The native loaders repeat these
// headers after a redirect, and the routes of a file never answer with one.
const withLogin = (uri: string): MediaRequest => ({ uri, headers: assetAuthHeaders() });

/** The version moves the address, or the memory would show a picture from before its change. */
export function pictureRequest(source: MediaSource, version?: number): MediaRequest {
  if (!("file" in source)) return { uri: source.uri };
  const uri = buildFileUrl(source.file.organizationId, source.file.fileId);
  return withLogin(version ? `${uri}?v=${version}` : uri);
}

/** A video or sound. `copyVersion` asks for the copy the server made for players. */
export function streamRequest(source: MediaSource, copyVersion?: number): MediaRequest {
  if (!("file" in source)) return { uri: source.uri };
  const { organizationId, fileId } = source.file;
  return withLogin(
    copyVersion === undefined
      ? buildMediaUrl(organizationId, fileId)
      : buildPlaybackUrl(organizationId, fileId, copyVersion),
  );
}

/** First picture of a video, as the server drew it. */
export function posterRequest(file: FileRef, version?: number): MediaRequest {
  return withLogin(buildThumbnailUrl(file.organizationId, file.fileId, version));
}
