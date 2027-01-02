import React, { useImperativeHandle, useRef, useState } from "react";
import { Platform, ScrollView } from "react-native";
import type { NativeScrollEvent, NativeSyntheticEvent, ScrollViewProps } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import type { KeyboardAwareScrollViewRef } from "react-native-keyboard-controller";
import { ErrorState } from "@shared/components/ErrorState";
import { LoadingState } from "@shared/components/LoadingState";
import { OfflineState } from "@shared/components/OfflineState";
import {
  usePageScrollProps,
  useScrollIntoView,
  useScrollToStart,
} from "@shared/components/scrollInsets";
import type { Refresh } from "@shared/components/scrollInsets";
import { ScrollIntoViewContext } from "@shared/components/scrollIntoView";
import { useScreenScroll, useScreenState } from "@shared/components/screenState";
import { useOffline } from "@shared/hooks/useOffline";
import { createValueStore } from "@shared/lib/valueStore";
import { PAGE_SCROLL_STEP, PageScrollContext } from "@shared/media/pageScroll";
import { SPACE } from "@theme/tokens";

// Room between the caret and the keyboard, enough to see the edge of the field.
const CARET_GAP = 28;

type ScreenScrollProps = Omit<ScrollViewProps, "refreshControl" | "horizontal"> & {
  /** Keeps the focused field above the keyboard. For every page with a text field. */
  keyboard?: boolean;
  /** What lies on top of the keyboard, such as the tools of an editor. */
  toolsHeight?: number;
  /** Space between the sections. */
  gap?: number;
  refresh?: Refresh;
  state?: "loading" | "error" | "ready";
  onRetry?: () => void;
  /** Replaces the default skeleton. */
  loading?: React.ReactNode;
  /** Replaces the default error, for content that can be gone for good. */
  error?: React.ReactNode;
  ref?: React.Ref<ScrollView>;
};

/** The scrolling body of a detail page, a form or a settings page. */
export function ScreenScroll({
  keyboard = false,
  toolsHeight = 0,
  gap = SPACE.xxl,
  refresh,
  state = "ready",
  onRetry,
  loading,
  error,
  contentContainerStyle,
  onScroll,
  children,
  ref,
  ...rest
}: ScreenScrollProps) {
  const { background } = useScreenState();
  const offline = useOffline();
  const scroller = useRef<ScrollView>(null);
  useImperativeHandle(ref, () => scroller.current as ScrollView, []);
  useScrollToStart(scroller);
  const { contentBottom, scrollProps } = usePageScrollProps(refresh);
  const [steps] = useState(() => createValueStore(0));
  const reportScroll = useScreenScroll(onScroll);
  const offset = useRef(0);
  const scrollIntoView = useScrollIntoView(scroller, offset, contentBottom);
  const props = {
    ...scrollProps,
    ...rest,
    onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      offset.current = event.nativeEvent.contentOffset.y;
      steps.set(Math.round(offset.current / PAGE_SCROLL_STEP));
      reportScroll(event);
    },
    contentContainerStyle: [
      {
        gap,
        flexGrow: 1,
        paddingTop: background === "grouped" ? SPACE.lg : SPACE.sm,
        paddingBottom: contentBottom + toolsHeight,
      },
      contentContainerStyle,
    ],
    children:
      state === "loading" ? (
        offline ? (
          <OfflineState />
        ) : (
          (loading ?? <LoadingState />)
        )
      ) : state === "error" ? (
        (error ?? <ErrorState onRetry={onRetry} />)
      ) : (
        <ScrollIntoViewContext.Provider value={scrollIntoView}>
          {children}
        </ScrollIntoViewContext.Provider>
      ),
  };
  return (
    <PageScrollContext.Provider value={steps}>
      {/* The keyboard library has no web part. */}
      {keyboard && Platform.OS !== "web" ? (
        <KeyboardAwareScrollView
          {...props}
          ref={scroller as React.Ref<KeyboardAwareScrollViewRef>}
          bottomOffset={CARET_GAP + toolsHeight}
        />
      ) : (
        <ScrollView {...props} ref={scroller} />
      )}
    </PageScrollContext.Provider>
  );
}
