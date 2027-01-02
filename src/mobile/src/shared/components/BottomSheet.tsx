import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef } from "react";
import {
  Modal,
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import type { PanGesture } from "react-native-gesture-handler";
import Animated, {
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
  Extrapolation,
} from "react-native-reanimated";
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import { SurfaceLevelContext } from "@shared/components/surfaceLevel";
import { ModalLevelContext, useModalTurn } from "@shared/hooks/useModalTurn";
import { useTheme } from "@shared/hooks/useTheme";
import { useWindowInsets } from "@shared/navigation/windowInsets";
import { withAlpha } from "@theme/colorUtils";
import { perPlatform } from "@theme/platform";
import { RADIUS, SPACE } from "@theme/tokens";

type BottomSheetProps = {
  visible: boolean;
  onClose: () => void;
  children: React.ReactNode;
  /** Overrides the sheet container (height, maxHeight, radius). */
  style?: StyleProp<ViewStyle>;
  /** Safe-area bottom padding is applied unless the content owns its own. */
  padBottom?: boolean;
  /**
   * Claims every pixel between the status bar and the keyboard, instead of
   * sizing to the content under an 80% cap. For sheets whose content is one
   * editable body (a description, a note) where the room to type IS the point.
   */
  fill?: boolean;
};

const ENTER_MS = 260;
const EXIT_MS = 200;
// Past a quarter of the sheet, or on a fast flick, the drag reads as dismiss.
const DISMISS_RATIO = 0.25;
const DISMISS_VELOCITY = 800;
// An overshoot would lift the sheet off the bottom edge and show a gap below it.
const SNAP_BACK = { damping: 26, stiffness: 220, overshootClamping: true };
// Floor for the keyboard-shrunk cap, so an unusually tall keyboard leaves a
// scrollable sheet rather than a sliver or a negative height.
const MIN_SHEET_HEIGHT = 160;
// Breathing room under the sheet's last control, on top of any safe-area inset.
export const SHEET_PAD_BOTTOM = SPACE.sm;
// What a `fill` sheet leaves below the status bar: enough backdrop to still be
// tappable, and enough to read as a sheet rather than a second screen.
const FILL_TOP_GAP = 12;
// A drag has to travel before it starts, so a press on a header button stays a press.
const DRAG_START = 6;

type SheetControls = {
  createDrag: () => PanGesture;
  closeThen: (run: () => void) => void;
};

const SheetContext = createContext<SheetControls | null>(null);

/** Lets the content of a sheet be dragged like its grabber. Outside of a sheet it does nothing. */
export function SheetDragArea({ children }: { children: React.ReactElement }) {
  const createDrag = useContext(SheetContext)?.createDrag;
  const drag = useMemo(() => createDrag?.(), [createDrag]);
  return drag ? <GestureDetector gesture={drag}>{children}</GestureDetector> : children;
}

/**
 * Closes the sheet around and runs the rest. On iOS that is after the sheet is gone, since a picker
 * or a share dialog that opens over a closing sheet is taken away with it.
 */
export function useCloseThen(): (run: () => void) => void {
  const sheet = useContext(SheetContext);
  if (!sheet) throw new Error("useCloseThen needs a BottomSheet around it.");
  return sheet.closeThen;
}

const atOnce = (run: () => void) => run();

/** For something that leads away: a sheet around it closes first. Without one it runs at once. */
export function useLeaveSheet(): (run: () => void) => void {
  return useContext(SheetContext)?.closeThen ?? atOnce;
}

/**
 * Shell of every sheet: the modal, the scrim, the grabber and the drag that closes it. The
 * animation is ours and not the one of `Modal`, which no finger can drive. When it may be on screen
 * is decided by `useModalTurn`, so a sheet can open in the same moment as another one closes.
 */
export function BottomSheet({
  visible,
  onClose,
  children,
  style,
  padBottom = true,
  fill = false,
}: BottomSheetProps) {
  const T = useTheme();
  const insets = useWindowInsets();
  const { height: windowHeight } = useWindowDimensions();
  const reducedMotion = useReducedMotion();

  const { slot, stage, modalProps } = useModalTurn(visible);
  const sheetHeight = useSharedValue(windowHeight);
  const translateY = useSharedValue(windowHeight);
  // Same source as KeyboardSpacer and the chat composer. RN's own
  // `Keyboard.endCoordinates.height` is NOT interchangeable here: on Android it
  // reports the ime inset without the toolbar/suggestion strip some keyboards
  // draw above it, which left the sheet lifted some 50dp short - exactly enough
  // to bury the composer it was lifting for.
  const keyboard = useReanimatedKeyboardAnimation();

  useEffect(() => {
    if (stage === "shown") {
      translateY.value = reducedMotion ? 0 : withTiming(0, { duration: ENTER_MS });
      return;
    }
    if (stage !== "leaving") return;
    if (reducedMotion) {
      translateY.value = sheetHeight.value;
      slot.contentLeft();
      return;
    }
    // A JS timer, not a withTiming completion callback: runOnJS from a
    // completion callback is a use-after-free on Android - worklets frees the
    // closure when the animation ends, and on a congested JS thread the queued
    // call runs after the free and aborts the process (reanimated#9786). This
    // sheet often exits at the busiest possible moment (a call just connected),
    // which made that race a process death on a large share of call joins. The
    // cleanup covers a reopen mid-exit.
    translateY.value = withTiming(sheetHeight.value, { duration: EXIT_MS });
    const exit = setTimeout(slot.contentLeft, EXIT_MS);
    return () => clearTimeout(exit);
  }, [stage, slot, reducedMotion, sheetHeight, translateY]);

  // Owners clear what the sheet is about in the moment they close it. It keeps its last content
  // while it slides away.
  const lastContent = useRef(children);
  const visibleRef = useRef(visible);
  useEffect(() => {
    visibleRef.current = visible;
    if (visible) lastContent.current = children;
  }, [visible, children]);

  const dismissByDrag = useCallback(() => {
    onClose();
    // The owner can refuse to close, for example while it saves. The sheet comes back then.
    setTimeout(() => {
      if (visibleRef.current) translateY.value = withSpring(0, SNAP_BACK);
    }, EXIT_MS);
  }, [onClose, translateY]);

  // Only the grabber and the header drag: most sheets hold a scroll view, and a pan over the
  // whole surface would fight it for the gesture.
  const createDrag = useCallback(
    () =>
      Gesture.Pan()
        .activeOffsetY([-DRAG_START, DRAG_START])
        .onUpdate((e) => {
          translateY.value = Math.max(0, e.translationY);
        })
        .onEnd((e) => {
          const past = e.translationY > sheetHeight.value * DISMISS_RATIO;
          if (past || e.velocityY > DISMISS_VELOCITY) {
            translateY.value = withTiming(sheetHeight.value, { duration: EXIT_MS });
            runOnJS(dismissByDrag)();
          } else {
            translateY.value = withSpring(0, SNAP_BACK);
          }
        }),
    [dismissByDrag, sheetHeight, translateY],
  );
  const grabberDrag = useMemo(() => createDrag(), [createDrag]);

  const closeThen = useCallback(
    (run: () => void) => {
      // A second tap while the sheet slides away.
      if (slot.stage.get() !== "shown") return;
      slot.afterwards(run);
      onClose();
    },
    [slot, onClose],
  );
  const controls = useMemo(() => ({ createDrag, closeThen }), [createDrag, closeThen]);

  // A Modal is its own window that no KeyboardSpacer reaches, and
  // KeyboardProvider has turned off Android's native resize - lifting the sheet
  // by the keyboard is what keeps a focused input visible. The cap has to shrink
  // by the same amount or the sheet is merely pushed, and a sheet that sets its
  // own height (see dmSheet, commentsSheet) would slide its header off the top.
  const sheetStyle = useAnimatedStyle(() => {
    const inset = -keyboard.height.value;
    const ceiling = fill ? windowHeight - insets.top - FILL_TOP_GAP : windowHeight * 0.8;
    const cap = Math.max(MIN_SHEET_HEIGHT, ceiling - inset);
    const base = {
      transform: [{ translateY: translateY.value }],
      bottom: inset,
      maxHeight: cap,
      // A cap alone only stops a sheet growing; the content still decides how
      // tall it is. Filling the space has to be stated as a height, or a short
      // body would sit in a small sheet with the room it asked for left empty.
      ...(fill ? { height: cap } : null),
    };
    if (!padBottom) return base;
    // The safe-area padding exists to clear the system nav bar at the bottom of
    // the screen. Lifted above the keyboard the sheet no longer touches that
    // edge, so the very same padding turns into a band of dead space between
    // the sheet's last control and the keys - on a three-button nav bar, some
    // 48dp of it.
    return {
      ...base,
      paddingBottom: (inset > 0 ? 0 : insets.bottom) + SHEET_PAD_BOTTOM,
    };
  });
  const backdropStyle = useAnimatedStyle(() => ({
    opacity: interpolate(translateY.value, [0, sheetHeight.value], [1, 0], Extrapolation.CLAMP),
  }));

  if (stage === "hidden") return null;

  return (
    <Modal
      {...modalProps}
      transparent
      animationType="none"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      {/* Android needs a root inside the modal for detectors to receive touches
        (the shell's root does not reach into a separate modal window). */}
      <GestureHandlerRootView style={styles.fill}>
        <Animated.View style={[styles.backdrop, backdropStyle]}>
          <Pressable style={styles.fill} onPress={onClose} accessibilityLabel="Close" />
        </Animated.View>

        <Animated.View
          style={[
            styles.sheet,
            { backgroundColor: T.sheet },
            style,
            // After the caller's style, never before: a sheet that sets its own
            // height must not out-rank the keyboard clamp inside sheetStyle.
            sheetStyle,
          ]}
          onLayout={(e) => {
            sheetHeight.value = e.nativeEvent.layout.height;
          }}
        >
          <GestureDetector gesture={grabberDrag}>
            <View style={styles.grabZone}>
              <View style={[styles.handle, { backgroundColor: withAlpha(T.textDim, 0.5) }]} />
            </View>
          </GestureDetector>
          <SheetContext.Provider value={controls}>
            <ModalLevelContext.Provider value={slot}>
              <SurfaceLevelContext.Provider value="sheet">
                {visible ? children : lastContent.current}
              </SurfaceLevelContext.Provider>
            </ModalLevelContext.Provider>
          </SheetContext.Provider>
        </Animated.View>
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: {
    flex: 1,
  },
  backdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: "rgba(0,0,0,0.45)",
  },
  sheet: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    maxHeight: "80%",
    borderTopLeftRadius: RADIUS.sheet,
    borderTopRightRadius: RADIUS.sheet,
    borderCurve: "continuous",
  },
  // Larger than the grabber it draws, which nobody can hit exactly.
  grabZone: {
    paddingTop: perPlatform({ ios: 7, android: 14 }),
    paddingBottom: 10,
    alignItems: "center",
  },
  handle: {
    ...perPlatform({ ios: { width: 36, height: 5 }, android: { width: 32, height: 4 } }),
    borderRadius: 3,
  },
});
