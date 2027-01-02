import { useEffect, useState } from "react";
import type { RefObject } from "react";
import type { TextInput } from "react-native";
import { focusField } from "@shared/lib/focusField";
import { isIOS } from "@theme/platform";

/**
 * Opens the keyboard for a field as it appears. Returns what the input takes as `autoFocus`: in a
 * sheet of Android it would ask before the window of the sheet is in front, and nothing comes up.
 */
export function useAutoFocus(field: RefObject<TextInput | null>, wanted = false): boolean {
  const [isFirst] = useState(wanted);
  useEffect(() => {
    if (isFirst && !isIOS) focusField(field);
  }, [isFirst, field]);
  return wanted && isIOS;
}
