import React, {
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { FlatList, Platform, StyleSheet, View } from "react-native";
import type { FlatListProps, LayoutChangeEvent } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import type { SharedValue } from "react-native-reanimated";
import {
  KeyboardEvents,
  KeyboardGestureArea,
  KeyboardStickyView,
  useReanimatedKeyboardAnimation,
} from "react-native-keyboard-controller";
import type { NativeStackNavigationOptions } from "expo-router";
import { HeaderHeightContext } from "expo-router/react-navigation";
import { EdgeFade } from "@shared/components/EdgeFade";
import { useScreenState } from "@shared/components/screenState";
import { ScrollIntoViewContext, wayIntoSight } from "@shared/components/scrollIntoView";
import { useBottomInset } from "@shared/navigation/barInsets";
import { useKeyboardOffset } from "@shared/navigation/keyboardOffset";
import { isIOS } from "@theme/platform";
import { SPACE } from "@theme/tokens";
import type { ConversationRow } from "@features/chat/conversationRows";

/**
 * Within this much of the newest message (offset 0, the list is inverted) the reader counts as "at
 * the end" and new rows are followed automatically, so sending needs no scroll of its own.
 */
export const NEAR_END_PX = 120;

/** `nativeID` of the composer input, which ties it to the drag that closes the keyboard. */
export const COMPOSER_INPUT_ID = "conversation-composer";

// Before Android 11 no app can move the keyboard along with the finger.
const DISMISS_MODE =
  Platform.OS === "android" && Number(Platform.Version) < 30 ? "on-drag" : "interactive";

/**
 * The full screen back swipe of iOS 26 goes the way of swipe to reply, and its scroll edge effects
 * land on the wrong edge of a flipped list (expo/expo#44480).
 */
export const CONVERSATION_SCREEN_OPTIONS: NativeStackNavigationOptions = {
  fullScreenGestureEnabled: false,
  scrollEdgeEffects: { top: "hidden", bottom: "hidden" },
};

/** Between the composer and the bottom bar. */
const FOOTER_GAP = SPACE.sm;

type ComposerSpace = {
  /** Height of the composer block at rest. The list pads itself with it. */
  rest: number;
  /** What the block has on top of that: a banner, more lines, the tools. */
  growth: SharedValue<number>;
  onLayout: (event: LayoutChangeEvent) => void;
};

/**
 * Growth of the composer is a move of the transcript and never a new padding. A padding lays out
 * every mounted row again, in the same frames in which the keyboard moves.
 */
export function useComposerSpace(): ComposerSpace {
  // The block without a composer in it, as it is while the channel loads.
  const bare = Math.round(useBottomInset(FOOTER_GAP));
  const [rest, setRest] = useState(0);
  const restRef = useRef(0);
  const growth = useSharedValue(0);
  const onLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const height = Math.round(event.nativeEvent.layout.height);
      if (restRef.current <= bare || height < restRef.current) {
        restRef.current = height;
        setRest(height);
      }
      growth.set(Math.max(0, height - restRef.current));
    },
    [bare, growth],
  );
  return { rest, growth, onLayout };
}

/** Space the transparent header of iOS takes from a conversation. */
function useConversationTop(): number {
  const headerHeight = useContext(HeaderHeightContext) ?? 0;
  return isIOS ? headerHeight : 0;
}

// Read once the keyboard stands still. A render in the middle of its animation would be seen.
function useSettledKeyboardHeight(): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const shown = KeyboardEvents.addListener("keyboardDidShow", (e) => setHeight(e.height));
    const hidden = KeyboardEvents.addListener("keyboardDidHide", () => setHeight(0));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);
  return height;
}

type ConversationListProps = Omit<
  FlatListProps<ConversationRow>,
  "data" | "onScroll" | "inverted" | "contentContainerStyle"
> & {
  ref?: React.Ref<FlatList<ConversationRow>>;
  rows: ConversationRow[];
  space: ComposerSpace;
  /** Distance to the newest message. */
  onScrollOffset?: (offset: number) => void;
  /** Off while the rows are a part of the history that does not reach the newest message. */
  follows?: boolean;
  /** Rows that do not fill the screen stand below the header and not above the composer. */
  startsAtTop?: boolean;
};

const keyOf = (row: ConversationRow) => row.message.id;

/**
 * Transcript of a channel or a thread. It fills the screen behind the header and the composer. With
 * the keyboard it moves up as a whole and keeps its size: a new height would lay out all rows
 * again, and a content inset is not known to the native code that follows new messages.
 */
export function ConversationList({
  ref,
  rows,
  space,
  onScrollOffset,
  follows = true,
  startsAtTop = false,
  onLayout,
  onContentSizeChange,
  ...rest
}: ConversationListProps) {
  const { setOffset } = useScreenState();
  const keyboardOffset = useKeyboardOffset();
  const keyboardHeight = useSettledKeyboardHeight();
  const top = useConversationTop();

  // Space between the last row and the composer. The composer takes it before the rows have to move.
  const room = useSharedValue(0);
  const [hasRoom, setHasRoom] = useState(false);
  const keyboard = useReanimatedKeyboardAnimation();
  const { growth } = space;
  const { opened } = keyboardOffset;
  const rowsStyle = useAnimatedStyle(() => {
    const byKeyboard = Math.max(0, -keyboard.height.get() - opened * keyboard.progress.get());
    const spared = Math.min(room.get(), byKeyboard + growth.get());
    return { transform: [{ translateY: spared - growth.get() }] };
  });

  // The header is raised while messages lie under it, and those are the older ones above.
  const extent = useRef({ content: 0, viewport: 0, offset: 0 });
  const reportScroll = useCallback(() => {
    const { content, viewport, offset } = extent.current;
    setOffset(content - viewport - offset);
  }, [setOffset]);
  useEffect(() => () => setOffset(0), [setOffset]);

  const list = useRef<FlatList<ConversationRow>>(null);
  useImperativeHandle(ref, () => list.current as FlatList<ConversationRow>, []);
  const frame = useRef<View>(null);
  const covered = space.rest + top;
  const scrollIntoView = useCallback(
    (part: View) => {
      part.measureInWindow((_x, y, _width, height) => {
        frame.current?.measureInWindow((_left, start, _wide, visible) => {
          const sight = { top: start + top, height: visible - covered };
          const way = wayIntoSight({ top: y, height }, sight);
          if (way === 0) return;
          // The list is upside down, so its offset grows towards the older messages.
          const offset = Math.max(0, extent.current.offset - way);
          list.current?.scrollToOffset({ offset, animated: true });
        });
      });
    },
    [covered, top],
  );

  // The oldest messages lie above the screen while the keyboard is up. This makes them reachable.
  const lifted = hasRoom ? 0 : Math.max(0, keyboardHeight - opened);

  return (
    <ScrollIntoViewContext.Provider value={scrollIntoView}>
      <KeyboardGestureArea
        interpolator="ios"
        textInputNativeID={COMPOSER_INPUT_ID}
        style={styles.clip}
      >
        <KeyboardStickyView offset={keyboardOffset} style={styles.fill}>
          <Animated.View ref={frame} style={[styles.fill, rowsStyle]}>
            <FlatList
              ref={list}
              data={rows}
              keyExtractor={keyOf}
              inverted
              showsVerticalScrollIndicator={false}
              contentInsetAdjustmentBehavior="never"
              automaticallyAdjustContentInsets={false}
              // Anchors the visible rows so nothing above jumps when a row is
              // inserted or changes height - a sent message, a tool pane unfolding,
              // markdown reflowing, an older page landing. autoscrollToTopThreshold
              // is what still carries the reader to a new message while they sit at
              // the newest end (offset 0 here, since the list is inverted).
              maintainVisibleContentPosition={{
                minIndexForVisible: 0,
                autoscrollToTopThreshold: follows ? NEAR_END_PX : undefined,
              }}
              contentContainerStyle={{
                flexGrow: startsAtTop ? 1 : undefined,
                paddingTop: space.rest + SPACE.md,
                paddingBottom: top + SPACE.md + lifted,
              }}
              // The list is upside down, so its header is what stands below the last row.
              ListHeaderComponent={
                startsAtTop ? (
                  <View
                    style={styles.fill}
                    onLayout={(event) => {
                      const { height } = event.nativeEvent.layout;
                      room.set(height);
                      setHasRoom(height > 0);
                    }}
                  />
                ) : undefined
              }
              ListHeaderComponentStyle={startsAtTop ? styles.room : undefined}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode={DISMISS_MODE}
              scrollEventThrottle={16}
              onScroll={(event) => {
                extent.current.offset = event.nativeEvent.contentOffset.y;
                reportScroll();
                onScrollOffset?.(extent.current.offset);
              }}
              onLayout={(event) => {
                extent.current.viewport = event.nativeEvent.layout.height;
                reportScroll();
                onLayout?.(event);
              }}
              onContentSizeChange={(width, height) => {
                extent.current.content = height;
                reportScroll();
                onContentSizeChange?.(width, height);
              }}
              {...rest}
            />
          </Animated.View>
        </KeyboardStickyView>
      </KeyboardGestureArea>
    </ScrollIntoViewContext.Provider>
  );
}

/** Block at the bottom of a conversation. It rides on the keyboard, together with the list. */
export function ConversationFooter({
  space,
  floating,
  children,
}: {
  space: ComposerSpace;
  /** Over the end of the transcript, not a part of the space the block takes. */
  floating?: React.ReactNode;
  children: React.ReactNode;
}) {
  const paddingBottom = useBottomInset(FOOTER_GAP);
  return (
    <KeyboardStickyView offset={useKeyboardOffset()} style={styles.footer} pointerEvents="box-none">
      {space.rest > 0 ? <EdgeFade edge="bottom" height={space.rest + SPACE.xxl} /> : null}
      {floating}
      <View
        onLayout={space.onLayout}
        style={{ paddingBottom }}
        pointerEvents="box-none"
        collapsable={false}
      >
        {children}
      </View>
    </KeyboardStickyView>
  );
}

/** Fades messages under the transparent header of iOS. */
export function ConversationTopFade() {
  const top = useConversationTop();
  return top > 0 ? <EdgeFade edge="top" height={top + SPACE.md} /> : null;
}

/** Place of an empty, loading or failed conversation, clear of header and composer. */
export function ConversationState({
  space,
  children,
}: {
  space: ComposerSpace;
  children: React.ReactNode;
}) {
  const top = useConversationTop();
  return (
    <View style={[styles.fill, { paddingTop: top, paddingBottom: space.rest }]}>{children}</View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  room: { flexGrow: 1 },
  // The list rides up under the header, and nothing else hides that part.
  clip: { flex: 1, overflow: "hidden" },
  footer: { position: "absolute", left: 0, right: 0, bottom: 0 },
});
