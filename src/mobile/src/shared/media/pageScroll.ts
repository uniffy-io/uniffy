import { createContext, useContext, useLayoutEffect, useState } from "react";
import type { RefObject } from "react";
import { useWindowDimensions } from "react-native";
import type { View } from "react-native";
import type { ValueStore } from "@shared/lib/valueStore";
import { isNear } from "@shared/media/shapes";

/**
 * Changes as a page scrolls, once per step. `ScreenScroll` keeps all of its content mounted, so
 * pictures in it have to find out on their own that they are out of sight. A list does that itself.
 */
export const PageScrollContext = createContext<ValueStore<number> | null>(null);

export const PAGE_SCROLL_STEP = 160;

/** Whether a part of a page is on the screen or close to it. */
export function useNearScreen(ref: RefObject<View | null>): boolean {
  const scroll = useContext(PageScrollContext);
  const { height } = useWindowDimensions();
  const [near, setNear] = useState(!scroll);
  useLayoutEffect(() => {
    if (!scroll) return;
    const look = () =>
      ref.current?.measureInWindow((_x, top, _width, ownHeight) =>
        setNear((was) => isNear({ top, bottom: top + ownHeight }, height, was)),
      );
    look();
    return scroll.subscribe(look);
  }, [scroll, ref, height]);
  return near;
}
