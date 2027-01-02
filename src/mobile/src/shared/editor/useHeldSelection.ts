import { useEffect, useState, type RefObject } from "react";
import { Platform } from "react-native";
import type { TextInput } from "react-native";
import { createHeldSelection } from "@shared/editor/heldSelection";
import { selectText } from "@shared/lib/focusField";

/** Places the cursor of an input that has its text as children. */
export function useHeldSelection(field: RefObject<TextInput | null>) {
  const [held] = useState(() =>
    createHeldSelection(
      ({ start, end }) => selectText(field, start, end),
      Platform.OS === "android",
    ),
  );
  useEffect(() => held.release, [held]);
  return held;
}
