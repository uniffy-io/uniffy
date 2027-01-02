import { useCallback, useContext, useLayoutEffect, useRef } from "react";
import type { RefObject } from "react";
import type { ScrollView } from "react-native";
import { HeaderHeightContext } from "expo-router/react-navigation";
import type { DrawnMarkdown } from "@shared/components/MarkdownRenderer";
import { isIOS } from "@theme/platform";

// Leaves the heading just below the top edge rather than flush on it.
const ROOM_ABOVE = 12;

/** Scrolls a page to the headings of its text, by their number in the outline. */
export function useHeadingJump(
  page: RefObject<ScrollView | null>,
  text: RefObject<DrawnMarkdown | null>,
) {
  const headerHeight = useContext(HeaderHeightContext) ?? 0;
  const places = useRef(new Map<number, number>());
  // A heading that is not drawn yet.
  const wanted = useRef<number | null>(null);

  const jump = useCallback(
    (index: number) => {
      const top = places.current.get(index);
      if (top === undefined) {
        wanted.current = index;
        text.current?.drawAll();
        return;
      }
      wanted.current = null;
      // The transparent header of iOS covers the first part of the page.
      const covered = isIOS ? headerHeight : 0;
      page.current?.scrollTo({
        y: Math.max(-covered, top - covered - ROOM_ABOVE),
        animated: true,
      });
    },
    [headerHeight, page, text],
  );

  // Must not change with the header, or every heading would draw again.
  const newestJump = useRef(jump);
  useLayoutEffect(() => {
    newestJump.current = jump;
  }, [jump]);
  const onHeadingLayout = useCallback((index: number, y: number) => {
    places.current.set(index, y);
    if (wanted.current === index) newestJump.current(index);
  }, []);

  return { jump, onHeadingLayout };
}
