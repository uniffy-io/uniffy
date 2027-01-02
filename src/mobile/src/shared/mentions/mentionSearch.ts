import { createContext, useContext, type ComponentType, type RefObject } from "react";
import type { TextInput } from "react-native";
import type { ReferenceItem } from "@core/providers/UniffyContext";
import type { ShownEdit, ShownText, TextSelection } from "@shared/mentions/shownText";

export type FieldSuggestionsProps = {
  shown: ShownText;
  selection: TextSelection;
  edit: (change: (shown: ShownText, selection: TextSelection) => ShownEdit) => TextSelection;
  inputRef: RefObject<TextInput | null>;
  /** The cursor is in the text. */
  writing: boolean;
  /** Room below the list, for tools that lie over the end of the page. */
  roomBelow: number;
  /** Told with the height of the list, and with 0 when it goes. */
  onResize?: (height: number) => void;
};

export type ReferenceSheetProps = {
  visible: boolean;
  onClose: () => void;
  onPick: (item: ReferenceItem) => void;
};

type MentionSearch = {
  /** What an `@` in a field finds. */
  FieldSuggestions: ComponentType<FieldSuggestionsProps>;
  /** The picker of a sheet that has a field of its own. */
  ReferenceSheet: ComponentType<ReferenceSheetProps>;
};

/** Filled by the app, since a search knows every domain. */
export const MentionSearchContext = createContext<MentionSearch | null>(null);

export function useMentionSearch(): MentionSearch {
  const search = useContext(MentionSearchContext);
  if (!search) throw new Error("useMentionSearch must be used within MentionSearchContext");
  return search;
}
