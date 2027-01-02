import React, { useCallback, useContext, useEffect, useRef } from "react";
import { RefreshControl } from "react-native";
import type { FlatList, ScrollView, View } from "react-native";
import { useScrollToTop } from "expo-router";
import { HeaderHeightContext } from "expo-router/react-navigation";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { wayIntoSight } from "@shared/components/scrollIntoView";
import { useBottomInset } from "@shared/navigation/barInsets";
import { useTheme } from "@shared/hooks/useTheme";
import { isIOS } from "@theme/platform";

export type Refresh = { refreshing: boolean; onRefresh: () => void };

/** Props every scrolling page shares, so content ends clear of the header and the bar. */
export function usePageScrollProps(refresh?: Refresh) {
  const T = useTheme();
  const insets = useSafeAreaInsets();
  const bottomInset = useBottomInset();
  // iOS adds the safe area to the content on its own.
  const systemBottom = isIOS ? insets.bottom : 0;
  const contentBottom = bottomInset - systemBottom;
  return {
    contentBottom,
    scrollProps: {
      contentInsetAdjustmentBehavior: "automatic",
      // The start of a page lies at a negative offset below the transparent header.
      scrollToOverflowEnabled: true,
      scrollIndicatorInsets: { bottom: Math.max(0, contentBottom - 16) },
      scrollEventThrottle: 16,
      keyboardShouldPersistTaps: "handled",
      keyboardDismissMode: isIOS ? "interactive" : "on-drag",
      indicatorStyle: T.isDark ? "white" : "black",
      refreshControl: refresh ? (
        <RefreshControl
          refreshing={refresh.refreshing}
          onRefresh={refresh.onRefresh}
          tintColor={T.textDim}
          colors={[T.accentText]}
          progressBackgroundColor={T.surfaceHover}
        />
      ) : undefined,
    },
  } as const;
}

type Scroller = Partial<Pick<FlatList, "scrollToOffset"> & Pick<ScrollView, "scrollTo">>;

/** Scrolls the page to its start when the tab it is open in is chosen again. */
export function useScrollToStart(scroller: React.RefObject<Scroller | null>): void {
  const headerHeight = useContext(HeaderHeightContext) ?? 0;
  // The header shrinks while its large title is away. The start is below the full one.
  const fullHeader = useRef(0);
  useEffect(() => {
    fullHeader.current = Math.max(fullHeader.current, headerHeight);
  }, [headerHeight]);
  const target = useRef({
    scrollToTop: () => {
      const start = isIOS ? -fullHeader.current : 0;
      const page = scroller.current;
      if (page?.scrollToOffset) page.scrollToOffset({ offset: start, animated: true });
      else page?.scrollTo?.({ y: start, animated: true });
    },
  });
  useScrollToTop(target);
}

/** For `ScrollIntoViewContext` of a page. `offset` is where the page is scrolled to. */
export function useScrollIntoView(
  scroller: React.RefObject<ScrollView | null>,
  offset: React.RefObject<number>,
  contentBottom: number,
): (part: View) => void {
  const headerHeight = useContext(HeaderHeightContext) ?? 0;
  const covered = isIOS ? headerHeight : 0;
  return useCallback(
    (part) => {
      part.measureInWindow((_x, top, _width, height) => {
        scroller.current?.getNativeScrollRef()?.measureInWindow((_left, start, _wide, room) => {
          const sight = { top: start + covered, height: room - covered - contentBottom };
          const way = wayIntoSight({ top, height }, sight);
          if (way === 0) return;
          const y = Math.max(-covered, offset.current + way);
          scroller.current?.scrollTo({ y, animated: true });
        });
      });
    },
    [scroller, offset, covered, contentBottom],
  );
}
