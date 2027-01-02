import * as Y from "yjs";

// Canonical markdown field shared with the web editor and the backend
// snapshot pipeline (`Y.Text("markdown")`).
export const MARKDOWN_TEXT_FIELD = "markdown";
export const MARKDOWN_MIRROR_FIELD = "markdown_mirror";
export const MIRROR_ACTIVE_KEY = "active";

export function getMarkdownYText(ydoc: Y.Doc): Y.Text {
  return ydoc.get(MARKDOWN_TEXT_FIELD, Y.Text);
}
