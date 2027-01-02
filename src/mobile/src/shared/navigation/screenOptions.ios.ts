import type { NativeStackNavigationOptions } from "expo-router";
import { liquidGlass } from "@shared/lib/liquidGlass";

type HeaderOptions = { isDark: boolean; variant?: "root" | "detail" };

/**
 * Header options of a stack. A page adds its own title and actions through `ScreenHeader`. The bar
 * is transparent and its title has no color here: on glass the system adapts both to the content
 * below, and a blur effect must not meet the scroll edge effects of iOS 26.
 */
export function headerOptions({
  isDark,
  variant = "detail",
}: HeaderOptions): NativeStackNavigationOptions {
  return {
    headerShown: true,
    headerTransparent: true,
    headerShadowVisible: false,
    headerBackButtonDisplayMode: "minimal",
    headerBlurEffect: liquidGlass
      ? undefined
      : isDark
        ? "systemChromeMaterialDark"
        : "systemChromeMaterialLight",
    headerLargeTitleEnabled: variant === "root",
    headerLargeTitleShadowVisible: false,
    // The blur would also lie behind a large title at rest, where the page has not scrolled yet.
    headerLargeStyle:
      variant === "root" && !liquidGlass ? { backgroundColor: "transparent" } : undefined,
  };
}
