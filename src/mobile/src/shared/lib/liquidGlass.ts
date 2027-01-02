import { Platform } from "react-native";
import { requireOptionalNativeModule } from "expo";
import { isGlassEffectAPIAvailable, isLiquidGlassAvailable } from "expo-glass-effect";

/**
 * True where the system draws Liquid Glass. Metro can serve this bundle to an iOS client built
 * without the native module, where both checks throw, and some early iOS 26 builds have the design
 * but not the API.
 */
export const liquidGlass =
  Platform.OS === "ios" &&
  requireOptionalNativeModule("ExpoGlassEffect") != null &&
  isLiquidGlassAvailable() &&
  isGlassEffectAPIAvailable();
