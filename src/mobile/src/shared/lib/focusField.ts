import type { RefObject } from "react";
import { codegenNativeCommands, Platform } from "react-native";
import type { TextInput } from "react-native";
import { modals } from "@shared/hooks/useModalTurn";
import { isIOS } from "@theme/platform";

// What the same press changed is drawn first.
const RENDER_MS = 50;
// The window of a modal that just closed stays in front a little longer.
const WINDOW_MS = isIOS ? 0 : 60;
// A sheet that opens with a field needs about this long to come to the front.
const ASK_MS = 150;
const ASK_TIMES = 8;

// `TextInput.focus` does nothing for a field that has the caret, also when its keyboard is gone.
const android =
  Platform.OS === "android"
    ? codegenNativeCommands<{ focus: (field: TextInput) => void }>({ supportedCommands: ["focus"] })
    : null;

interface BrowserField {
  setSelectionRange(start: number, end: number): void;
}

/** Selects from `start` to `end` in a field. React Native Web has no `setSelection`. */
export function selectText(field: RefObject<TextInput | null>, start: number, end: number): void {
  if (Platform.OS === "web")
    (field.current as unknown as BrowserField | null)?.setSelectionRange(start, end);
  else field.current?.setSelection(start, end);
}

/** Android opens the keyboard only for the window in front, and does not try again by itself. */
function askForKeyboard(field: RefObject<TextInput | null>, times: number): void {
  if (!android || times === 0) return;
  if (field.current?.isFocused()) android.focus(field.current);
  setTimeout(() => askForKeyboard(field, times - 1), ASK_MS);
}

/** Puts the caret into a field and opens the keyboard, after a sheet that is closing over it. */
export function focusField(
  field: RefObject<TextInput | null>,
  selection?: { start: number; end: number },
): void {
  const focus = () => {
    field.current?.focus();
    if (selection) selectText(field, selection.start, selection.end);
    askForKeyboard(field, ASK_TIMES);
  };
  setTimeout(() => {
    if (modals.isSettled()) focus();
    else modals.whenSettled(() => setTimeout(focus, WINDOW_MS));
  }, RENDER_MS);
}
