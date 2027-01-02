import { useCallback } from "react";
import { useFocusedInputHandler } from "react-native-keyboard-controller";
import { useSharedValue } from "react-native-reanimated";

/** Tells where the line of the cursor ends, from the top of the input that has the focus. */
export function useCaretLine(): () => number {
  const end = useSharedValue(0);
  useFocusedInputHandler(
    {
      onSelectionChange: ({ selection }) => {
        "worklet";
        end.set(selection.end.y);
      },
    },
    [end],
  );
  return useCallback(() => end.get(), [end]);
}
