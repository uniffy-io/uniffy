import { createContext, useCallback, useContext } from "react";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import { HeaderHeightContext } from "expo-router/react-navigation";
import { createValueStore } from "@shared/lib/valueStore";
import type { ValueStore } from "@shared/lib/valueStore";
import { isIOS } from "@theme/platform";

// Less than this is a list that has not moved.
const SCROLLED_AFTER = 4;

export type ScreenBackground = "plain" | "grouped";

export type ScreenState = {
  background: ScreenBackground;
  /** Content moved under the header. */
  scrolled: ValueStore<boolean>;
  /** The title inside the page left the top edge, so the header shows it. */
  titlePassed: ValueStore<boolean>;
  setOffset: (offset: number) => void;
  setTitleEnd: (end: number) => void;
};

export function createScreenState(background: ScreenBackground): ScreenState {
  const scrolled = createValueStore(false);
  const titlePassed = createValueStore(false);
  let offset = 0;
  let titleEnd = Number.POSITIVE_INFINITY;
  const update = () => {
    scrolled.set(offset > SCROLLED_AFTER);
    titlePassed.set(offset >= titleEnd);
  };
  return {
    background,
    scrolled,
    titlePassed,
    setOffset: (next) => {
      offset = next;
      update();
    },
    setTitleEnd: (next) => {
      titleEnd = next;
      update();
    },
  };
}

export const ScreenStateContext = createContext<ScreenState>(createScreenState("plain"));

export function useScreenState(): ScreenState {
  return useContext(ScreenStateContext);
}

type ScrollHandler = (event: NativeSyntheticEvent<NativeScrollEvent>) => void;

/**
 * Tells the header how far the page scrolled. `ScreenScroll` and `ScreenList` do this, any other
 * scroll view passes the result as its `onScroll`.
 */
export function useScreenScroll(onScroll?: ScrollHandler): ScrollHandler {
  const { setOffset } = useScreenState();
  // iOS starts below its transparent header, at a negative offset of that height.
  const headerHeight = useContext(HeaderHeightContext) ?? 0;
  const start = isIOS ? headerHeight : 0;
  return useCallback(
    (event) => {
      setOffset(event.nativeEvent.contentOffset.y + start);
      onScroll?.(event);
    },
    [onScroll, setOffset, start],
  );
}
