import { createContext, useContext, useMemo } from "react";
import { useBottomInset } from "@shared/navigation/barInsets";

/** Height of the strip of a minimized call, which lies below every screen. 0 without a call. */
export const CallStripHeightContext = createContext(0);

/**
 * `offset` of a `KeyboardStickyView` that rests above the bottom bar. The keyboard rises from the
 * edge of the window, so it covers the call strip and the bar before it reaches the view.
 */
export function useKeyboardOffset(): { closed: number; opened: number } {
  const bottom = useBottomInset(0);
  const strip = useContext(CallStripHeightContext);
  return useMemo(() => ({ closed: 0, opened: bottom + strip }), [bottom, strip]);
}
