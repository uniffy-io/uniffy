import React, { useContext } from "react";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import { CallStripHeightContext } from "@shared/navigation/keyboardOffset";

/**
 * Last child of a screen that keeps what is above it over the keyboard, for content that has to
 * end there. `rest` is the space it takes while the keyboard is down. On Android nothing else
 * makes room: `KeyboardProvider` turns the resizing of the window off.
 */
export function KeyboardSpacer({ rest = 0 }: { rest?: number }) {
  const { height } = useReanimatedKeyboardAnimation();
  const strip = useContext(CallStripHeightContext);
  const style = useAnimatedStyle(() => ({ height: Math.max(rest, -height.value - strip) }));
  return <Animated.View style={style} pointerEvents="none" />;
}
