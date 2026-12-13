import type { SerializedFile } from "@/features/files/store/filesThunks";

export type DeepLinkStep =
  | { action: "fetch" }
  | { action: "wait" }
  | { action: "open"; file: SerializedFile; playlist: string[] };

/**
 * What the Files page does next for a `/files/:fileId` link. The linked file may sit outside every
 * loaded page, so only its own row is fetched; the viewer then waits for the first page so arrow
 * keys can walk the loaded list around it, or opens on that file alone when the list lacks it.
 */
export function deepLinkStep(
  fileId: string,
  file: SerializedFile | null,
  listLoading: boolean,
  listIds: string[],
): DeepLinkStep {
  if (!file) return { action: "fetch" };
  if (listLoading) return { action: "wait" };
  return { action: "open", file, playlist: listIds.includes(fileId) ? listIds : [fileId] };
}
