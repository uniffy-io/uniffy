import React from "react";
import type { NativeStackHeaderProps, NativeStackNavigationOptions } from "expo-router";
import { TopAppBar } from "@shared/components/TopAppBar";

type HeaderOptions = { isDark: boolean; variant?: "root" | "detail" };

/** Header options of a stack. A page adds its own title and actions through `ScreenHeader`. */
export function headerOptions({ variant = "detail" }: HeaderOptions): NativeStackNavigationOptions {
  return {
    headerShown: true,
    headerTransparent: false,
    header: ({ options, navigation, back }: NativeStackHeaderProps) =>
      React.createElement(TopAppBar, {
        title: options.title ?? "",
        variant,
        navigation:
          variant === "root" || !back
            ? undefined
            : { kind: "back", onPress: () => navigation.goBack() },
      }),
  };
}
