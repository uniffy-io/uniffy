import { useCallback, useMemo, type RefObject } from "react";
import type { TextInput } from "react-native";
import { applyMentionPick } from "@features/mentions/applyMentionPick";
import {
  findMentionToken,
  useMentionTypeahead,
  type SuggestionOrder,
} from "@features/mentions/useMentionTypeahead";
import type { SerializedSearchResult } from "@features/search/searchSerializer";
import { focusField } from "@shared/lib/focusField";
import {
  withoutNames,
  type ShownEdit,
  type ShownText,
  type TextSelection,
} from "@shared/mentions/shownText";

type Field = {
  shown: ShownText;
  selection: TextSelection;
  edit: (change: (shown: ShownText, selection: TextSelection) => ShownEdit) => TextSelection;
  inputRef: RefObject<TextInput | null>;
};

/** The `@` suggestions of a field, and what a tap on one does. */
export function useMentionSuggestions(
  { shown, selection, edit, inputRef }: Field,
  {
    order,
    staticEntries,
    enabled = true,
  }: {
    order: SuggestionOrder;
    staticEntries?: SerializedSearchResult[];
    enabled?: boolean;
  },
) {
  const searched = useMemo(() => (enabled ? withoutNames(shown) : ""), [enabled, shown]);
  const typeahead = useMentionTypeahead(searched, selection.start, order, staticEntries);
  const { token } = typeahead;

  const pick = useCallback(
    (item: SerializedSearchResult) => {
      if (!token) return;
      focusField(
        inputRef,
        edit((current, { start }) =>
          applyMentionPick(current, findMentionToken(withoutNames(current), start) ?? token, item),
        ),
      );
    },
    [edit, inputRef, token],
  );

  return { ...typeahead, pick };
}
