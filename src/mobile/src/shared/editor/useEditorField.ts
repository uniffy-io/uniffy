import { useState } from "react";
import { FORMAT_BAR_BLOCK } from "@shared/editor/FormatBar";
import { useTextEditor } from "@shared/editor/useTextEditor";

/** A Markdown text in a form, which goes out with the rest of it. Made for an `EditorField`. */
export function useEditorField(organizationId: string | null) {
  const editor = useTextEditor({ openedIn: organizationId });
  const [listHeight, setListHeight] = useState(0);
  return {
    editor,
    setListHeight,
    /** What the tools cover above the keyboard, for the scroll view of the form. */
    toolsHeight: editor.inText ? FORMAT_BAR_BLOCK + listHeight : 0,
  };
}

export type EditorFieldText = ReturnType<typeof useEditorField>;
