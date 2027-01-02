import React from "react";
import { Platform, Pressable, StyleSheet, View } from "react-native";
import type { PressableProps, StyleProp, ViewStyle } from "react-native";
import { useFills } from "@shared/components/surfaceLevel";
import { useTheme } from "@shared/hooks/useTheme";
import { withAlpha } from "@theme/colorUtils";

const PRESSED_OPACITY = 0.6;
const PRESSED_TINT = 0.12;
// Long enough that a finger starting a scroll does not light up the row it lands on.
const HIGHLIGHT_DELAY_MS = 60;

export type TouchProps = Omit<PressableProps, "children" | "style" | "android_ripple"> & {
  children?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  /**
   * What a press looks like on iOS: `highlight` fills the background, for full width rows, and
   * `fade` dims the content. Android answers both with a ripple.
   */
  feedback?: "highlight" | "fade" | "none";
  /** Android: a round ripple that may leave the bounds, for an icon without a background. */
  borderless?: boolean;
  /** Android: radius of a borderless ripple, when the bounds are larger than the circle. */
  rippleRadius?: number;
  ref?: React.Ref<View>;
};

export function Touch({
  children,
  style,
  feedback = "fade",
  borderless = false,
  rippleRadius,
  accessibilityRole,
  onPress,
  ...rest
}: TouchProps) {
  const T = useTheme();
  const { pressed: pressedFill } = useFills();
  const role = accessibilityRole ?? (onPress ? "button" : undefined);
  const shared = {
    ...rest,
    onPress,
    // The web draws this role as a <button>, which may not hold another one, and rows hold their
    // own actions.
    accessibilityRole: Platform.OS === "web" && role === "button" ? undefined : role,
  };

  if (feedback === "none") {
    return (
      <Pressable {...shared} style={style}>
        {children}
      </Pressable>
    );
  }

  if (Platform.OS === "android") {
    const tint = withAlpha(T.text, PRESSED_TINT);
    const corners = borderless ? null : cornersOf(style);
    // A ripple is always a rectangle or a circle: the platform does not clip it to the corners
    // of the view. A rounded shape gets a tint that follows its corners.
    if (corners) {
      return (
        <Pressable {...shared} style={style}>
          {({ pressed }) => (
            <>
              {pressed && (
                <View
                  pointerEvents="none"
                  style={[StyleSheet.absoluteFill, corners, { backgroundColor: tint }]}
                />
              )}
              {children}
            </>
          )}
        </Pressable>
      );
    }
    return (
      <Pressable
        {...shared}
        style={style}
        android_ripple={{ color: tint, borderless, radius: rippleRadius }}
      >
        {children}
      </Pressable>
    );
  }

  const pressedStyle =
    feedback === "highlight" ? { backgroundColor: pressedFill } : { opacity: PRESSED_OPACITY };
  return (
    <Pressable
      unstable_pressDelay={feedback === "highlight" ? HIGHLIGHT_DELAY_MS : undefined}
      {...shared}
      style={({ pressed }) => (pressed ? [style, pressedStyle] : style)}
    >
      {children}
    </Pressable>
  );
}

const CORNERS = [
  "borderRadius",
  "borderTopLeftRadius",
  "borderTopRightRadius",
  "borderBottomLeftRadius",
  "borderBottomRightRadius",
] as const;

function cornersOf(style: StyleProp<ViewStyle>): ViewStyle | null {
  const flat = StyleSheet.flatten(style);
  if (!flat || !CORNERS.some((corner) => flat[corner])) return null;
  return Object.fromEntries(CORNERS.map((corner) => [corner, flat[corner]]));
}
