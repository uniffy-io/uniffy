import { Platform } from "react-native";
import type { ViewStyle } from "react-native";

/** Shadow of a surface that floats over content. Liquid Glass brings its own and takes none. */
export function floatingShadow(elevation: 3 | 6): ViewStyle {
  if (Platform.OS === "android") return { elevation };
  // The `shadow` props of iOS are clipped with the view, and trace its content when it has no fill.
  return {
    boxShadow: elevation === 6 ? "0 8px 24px rgba(0,0,0,0.25)" : "0 4px 16px rgba(0,0,0,0.18)",
  };
}
