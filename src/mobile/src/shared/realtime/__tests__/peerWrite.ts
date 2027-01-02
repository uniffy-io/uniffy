import type * as Y from "yjs";
import {
  getMarkdownYText,
  MARKDOWN_MIRROR_FIELD,
  MIRROR_ACTIVE_KEY,
} from "@shared/realtime/markdownFields";
import { diffStrings } from "@shared/lib/textDiff";

/** Changes the text of a note as another writer does, with the smallest edit. */
export function peerWrite(ydoc: Y.Doc, next: string, origin: unknown): void {
  const ytext = getMarkdownYText(ydoc);
  const delta = diffStrings(ytext.toString(), next);
  if (!delta) return;
  ydoc.transact(() => {
    ydoc.getMap(MARKDOWN_MIRROR_FIELD).set(MIRROR_ACTIVE_KEY, false);
    if (delta.deleteCount > 0) ytext.delete(delta.index, delta.deleteCount);
    if (delta.insert.length > 0) ytext.insert(delta.index, delta.insert);
  }, origin);
}
