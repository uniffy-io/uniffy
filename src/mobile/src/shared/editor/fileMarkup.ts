export type MediaKind = "picture" | "video" | "audio";

export function mediaKind(mimeType: string): MediaKind | null {
  if (mimeType.startsWith("image/")) return "picture";
  if (mimeType.startsWith("video/")) return "video";
  return mimeType.startsWith("audio/") ? "audio" : null;
}

// The letters that the serializer of the web editor escapes in the description of a picture.
const SPECIAL =
  /\\(?=[!-/:-@[-`{-~])|[*`~[\]]|_(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])_|&(?=[#A-Za-z])|<(?=[!/?A-Za-z])/gu;

/** A picture, a video or a sound as the web editor writes it, letter for letter. */
export function mediaMarkup(
  kind: MediaKind,
  organizationId: string,
  fileId: string,
  name: string,
): string {
  const oneLine = name.replace(/\s+/g, " ").trim();
  if (kind === "picture") {
    // A description that is a number would be read as the size of the picture.
    const description = Number.isFinite(Number(oneLine)) ? "" : oneLine.replace(SPECIAL, "\\$&");
    return `![${description}](/api/files/${organizationId}/${fileId})`;
  }
  const title = oneLine.replace(/\[/g, "\uFF3B").replace(/\]/g, "\uFF3D");
  const address = `/api/media/${organizationId}/${fileId}`;
  return title ? `[[[${kind}|${address}|${title}]]]` : `[[[${kind}|${address}]]]`;
}
