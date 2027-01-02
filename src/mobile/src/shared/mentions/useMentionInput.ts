import { useEffect, useRef } from "react";
import type { TextInput } from "react-native";
import { useUniffy } from "@core/providers/UniffyContext";
import { useScreenFocusRef } from "@shared/hooks/useScreenFocusRef";
import { focusField } from "@shared/lib/focusField";
import type { FieldRules } from "@shared/mentions/shownField";
import { insertMention, type ShownText } from "@shared/mentions/shownText";
import { useShownField } from "@shared/mentions/useShownField";

/** A field that also takes the references picked for it. */
export function useMentionInput(
  initialSource?: string,
  onEdit?: (shown: ShownText, from: ShownText) => void,
  rules?: FieldRules,
) {
  const { pendingReference, clearPendingReference } = useUniffy();
  const screenFocused = useScreenFocusRef();
  const inputRef = useRef<TextInput>(null);
  const field = useShownField(initialSource, onEdit, rules);
  const { edit } = field;

  // Screens stack, and each can have a field. The reference belongs to the one in front.
  useEffect(() => {
    if (!pendingReference || !screenFocused.current) return;
    const caret = edit((shown, selection) =>
      insertMention(shown, { start: selection.start, end: selection.start }, pendingReference),
    );
    clearPendingReference();
    focusField(inputRef, caret);
  }, [pendingReference, clearPendingReference, screenFocused, edit]);

  return { ...field, inputRef };
}
