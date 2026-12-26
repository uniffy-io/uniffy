import React, { useEffect } from "react";
import { AccessibilityInfo, Platform, Text, type TextProps } from "react-native";

/**
 * Text that appears in answer to what the person did, such as a refusal. Android reads it through
 * the live region. iOS has no live regions, so it is announced there.
 */
export function AnnouncedText({
  children,
  ...props
}: Omit<TextProps, "children"> & { children: string }) {
  useEffect(() => {
    if (Platform.OS === "ios") AccessibilityInfo.announceForAccessibility(children);
  }, [children]);
  return (
    <Text accessibilityLiveRegion="polite" {...props}>
      {children}
    </Text>
  );
}
