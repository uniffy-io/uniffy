import { fileKind } from "@shared/files/fileKinds";
import { formatDuration } from "@shared/media/formatDuration";
import type { SerializedFile } from "@shared/media/serializedFile";

export type FileFact = { label: string; value: string };

/** How large a picture is, how long a recording or a document. */
export function mediaFacts(metadata: SerializedFile["metadata"]): FileFact[] {
  if (!metadata) return [];
  const facts: FileFact[] = [];
  const add = (label: string, value: string | false | undefined) => {
    if (value) facts.push({ label, value });
  };
  const { width, height, durationSeconds, pageCount } = metadata;
  add("Dimensions", !!width && !!height && `${width} × ${height}`);
  add("Length", !!durationSeconds && formatDuration(durationSeconds));
  add("Pages", !!pageCount && String(pageCount));
  return facts;
}

// The extension adds nothing to these.
const COMPLETE_NAMES = new Set(["Markdown", "PDF", "Text"]);

/** "PNG image", "Markdown", or the bare extension for a type the app has no name for. */
export function typeName(ext: string, mimeType: string): string {
  const { label } = fileKind(ext, mimeType);
  if (!ext || COMPLETE_NAMES.has(label)) return label;
  return `${ext.toUpperCase()} ${label.toLowerCase()}`;
}
