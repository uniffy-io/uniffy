import { createContext, useContext, useEffect } from "react";
import { useIsFocused } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { createValueStore } from "@shared/lib/valueStore";
import { isIOS, perPlatform } from "@theme/platform";
import { SPACE } from "@theme/tokens";

export const BAR_HEIGHT = perPlatform({ ios: 52, android: 56 });

/** Height the bottom bar covers, its gap to the screen edge included. 0 where there is no bar. */
export const BarInsetContext = createContext(0);

/** What the last row of a screen needs below it to stay clear of the bar or the home indicator. */
export function useBottomInset(extra: number = SPACE.lg): number {
  const bar = useContext(BarInsetContext);
  const { bottom } = useSafeAreaInsets();
  return Math.max(bar, bottom) + extra;
}

/**
 * Space below something that floats at the bottom edge. The home indicator of iOS may lie under
 * its lower part. The navigation buttons of Android may not.
 */
export function floatingGap(bottomInset: number): number {
  return isIOS ? Math.max(bottomInset - SPACE.md, SPACE.md) : bottomInset + SPACE.sm;
}

export function barBlockHeight(bottomInset: number): number {
  return BAR_HEIGHT + floatingGap(bottomInset);
}

export const barHidden = createValueStore(false);

export const wheelOpen = createValueStore(false);

/**
 * Takes the bar away while `active`, for the `ActionBar` that stands in its place. The bar is
 * shared by all tabs, so it is back as soon as another screen is on top.
 */
export function useHideBar(active: boolean): void {
  const hides = useIsFocused() && active;
  useEffect(() => {
    if (!hides) return;
    barHidden.set(true);
    return () => barHidden.set(false);
  }, [hides]);
}
