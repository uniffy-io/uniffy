import React, { useEffect } from "react";
import { Pressable, StyleSheet, Switch } from "react-native";
import type { AccessibilityProps } from "react-native";
import Animated, {
  interpolate,
  interpolateColor,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useTheme } from "@shared/hooks/useTheme";
import { isIOS, perPlatform } from "@theme/platform";
import { DURATION, TOUCH } from "@theme/tokens";

const TRACK_WIDTH = 52;
const TRACK_HEIGHT = 32;
const LINE = 2;
const THUMB = 24;
// The thumb is small while the switch is off.
const SMALL_THUMB = 16 / THUMB;
const INSET = (TRACK_HEIGHT - THUMB) / 2 - LINE;
const SLOP = (perPlatform(TOUCH) - TRACK_HEIGHT) / 2;

type ToggleProps = {
  value: boolean;
  onValueChange: (value: boolean) => void;
  disabled?: boolean;
} & AccessibilityProps;

/** A switch: the one of the system on iOS, the one of Material 3 elsewhere. */
export function Toggle({ value, onValueChange, disabled = false, ...rest }: ToggleProps) {
  const T = useTheme();
  const reducedMotion = useReducedMotion();
  const on = useSharedValue(value ? 1 : 0);
  useEffect(() => {
    on.set(withTiming(value ? 1 : 0, { duration: reducedMotion ? 0 : DURATION.fast }));
  }, [on, reducedMotion, value]);
  const track = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(on.get(), [0, 1], [T.surfaceHigh, T.accent]),
    borderColor: interpolateColor(on.get(), [0, 1], [T.outline, T.accent]),
  }));
  const thumb = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(on.get(), [0, 1], [T.outline, T.onAccent]),
    transform: [
      { translateX: on.get() * (TRACK_WIDTH - TRACK_HEIGHT) },
      { scale: interpolate(on.get(), [0, 1], [SMALL_THUMB, 1]) },
    ],
  }));

  if (isIOS) {
    return (
      <Switch
        value={value}
        onValueChange={onValueChange}
        disabled={disabled}
        trackColor={{ true: T.accent, false: T.surfaceHigh }}
        ios_backgroundColor={T.surfaceHigh}
        {...rest}
      />
    );
  }
  return (
    <Pressable
      onPress={() => onValueChange(!value)}
      disabled={disabled}
      hitSlop={SLOP}
      accessibilityRole="switch"
      accessibilityState={{ checked: value, disabled }}
      style={disabled ? styles.disabled : undefined}
      {...rest}
    >
      <Animated.View style={[styles.track, track]}>
        <Animated.View style={[styles.thumb, thumb]} />
      </Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  disabled: { opacity: 0.4 },
  track: {
    width: TRACK_WIDTH,
    height: TRACK_HEIGHT,
    borderRadius: TRACK_HEIGHT / 2,
    borderWidth: LINE,
    padding: INSET,
  },
  thumb: { width: THUMB, height: THUMB, borderRadius: THUMB / 2 },
});
