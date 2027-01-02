export type FileRef = { organizationId: string; fileId: string };

/** Where a picture, video or sound comes from: a file of this server, or an address as it is. */
export type MediaSource = { file: FileRef } | { uri: string };

const ID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const FILE_PATH = new RegExp(
  `^/(?:api/(?:files|media|thumbnails)|media-stream)/(${ID})/(${ID})(?:/|$)`,
  "i",
);
const INLINE_PICTURE = /^data:image\/(?:png|jpe?g|gif|webp);base64,/i;

/**
 * Reads an address that stands in a text. A file is known by its two ids only, so whatever else
 * the address holds never reaches a request that carries the login. Null for what may not load.
 */
export function mediaSource(address: string, serverOrigin: string): MediaSource | null {
  if (INLINE_PICTURE.test(address)) return { uri: address };
  try {
    const server = new URL(serverOrigin).origin;
    const url = new URL(address, server);
    const ids = url.origin === server ? FILE_PATH.exec(url.pathname) : null;
    if (ids) return { file: { organizationId: ids[1], fileId: ids[2] } };
    return url.protocol === "https:" ? { uri: url.href } : null;
  } catch {
    return null;
  }
}

/** The file behind an address of a picture, video or sound. Null when it is not on this server. */
export function ownFileId(address: string, serverOrigin: string): string | null {
  const source = mediaSource(address, serverOrigin);
  return source && "file" in source ? source.file.fileId : null;
}
