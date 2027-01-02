import type { File, TreeNode } from "@uniffy/proto/files/v1/files_pb";
import type { SearchResultItem } from "@uniffy/proto/search/v1/search_pb";
import { extFromFilename, formatSize } from "@shared/media/serializedFile";

export interface FolderNode {
  id: string;
  name: string;
  children: FolderNode[];
  // Subfolders plus files, as the server counts them.
  childCount: number;
}

export interface FileRow {
  id: string;
  name: string;
  ext: string;
  mimeType: string;
  size: string;
  version?: number;
}

export function itemCount(count: number): string {
  return `${count.toLocaleString("en-US")} ${count === 1 ? "item" : "items"}`;
}

function extFromMime(mime?: string): string | undefined {
  if (!mime) return undefined;
  const sub = mime.split("/")[1];
  if (!sub) return undefined;
  return sub.split("+")[0].toLowerCase();
}

export function treeToFolders(nodes: TreeNode[]): FolderNode[] {
  return nodes
    .filter((node) => node.isFolder)
    .map((node) => ({
      id: node.id,
      name: node.name,
      children: treeToFolders(node.children),
      childCount: node.childCount,
    }));
}

/** A file search hit as a list row. Size and version come from the search projection, so a
 *  hit indexed before they were projected shows neither. */
export function searchHitToRow(hit: SearchResultItem): FileRow {
  const mimeType = hit.metadata["mime_type"] ?? "";
  const sizeBytes = Number(hit.metadata["file_size"]);
  const version = Number(hit.metadata["file_version"]);
  return {
    id: hit.urn.split(":").pop() ?? hit.urn,
    name: hit.title,
    ext: extFromFilename(hit.title) || extFromMime(mimeType) || "",
    mimeType,
    size: Number.isFinite(sizeBytes) && hit.metadata["file_size"] ? formatSize(sizeBytes) : "",
    version: Number.isInteger(version) && version > 0 ? version : undefined,
  };
}

export function fileToRow(file: File): FileRow {
  return {
    id: file.id,
    name: file.filename,
    // A name without an extension still gets a badge from its MIME subtype.
    ext: extFromFilename(file.filename) || extFromMime(file.mimeType) || "",
    mimeType: file.mimeType,
    size: formatSize(Number(file.sizeBytes)),
    version: file.version,
  };
}
