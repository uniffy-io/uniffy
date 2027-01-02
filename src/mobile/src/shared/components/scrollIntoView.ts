import { createContext } from "react";
import type { View } from "react-native";

type Span = { top: number; height: number };

// Above a part stands a little of what comes before it, so a reader sees where it belongs.
const ROOM_ABOVE = 72;
const ROOM_BELOW = 24;

/** How far content has to move up, or down when negative, until a part of it is in sight. */
export function wayIntoSight(part: Span, sight: Span): number {
  const above = part.top - sight.top - ROOM_ABOVE;
  const below = part.top + part.height + ROOM_BELOW - (sight.top + sight.height);
  if (above < 0) return part.top < sight.top ? above : 0;
  return below > 0 ? Math.min(above, below) : 0;
}

/** Scrolls the page around it until a view is in sight. Does nothing where no page offers it. */
export const ScrollIntoViewContext = createContext<(part: View) => void>(() => {});
