import { createContext, useContext } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { EdgeInsets } from "react-native-safe-area-context";

/** Safe area of the window, which a page does not reach while the strip of a call is below it. */
export const WindowInsetsContext = createContext<EdgeInsets | null>(null);

/** Insets for the content of a `Modal`. It covers the whole window, wherever it is rendered. */
export function useWindowInsets(): EdgeInsets {
  const page = useSafeAreaInsets();
  return useContext(WindowInsetsContext) ?? page;
}
