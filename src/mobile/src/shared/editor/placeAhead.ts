import type { TextSelection } from "@shared/mentions/shownText";

/**
 * Where to put a cursor just before the input shows a text that is longer by `growth`. Android then
 * keeps its distance to the end, which brings it to `selection`. Null when no place does that.
 */
export function placeAhead({ start, end }: TextSelection, growth: number): TextSelection | null {
  const place = start - growth;
  return start === end && place >= 0 ? { start: place, end: place } : null;
}
