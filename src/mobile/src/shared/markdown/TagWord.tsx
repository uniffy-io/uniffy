import React from "react";
import { Text } from "react-native";
import { useLeaveSheet } from "@shared/components/BottomSheet";
import { useTheme } from "@shared/hooks/useTheme";
import { openRoute } from "@shared/navigation/openRoute";
import { FONT } from "@theme/typography";

/** `#tag` inside of a sentence. A text holds only its name, and the server finds the tag by it. */
export function TagWord({ name }: { name: string }) {
  const T = useTheme();
  const leaveSheet = useLeaveSheet();
  const tag = encodeURIComponent(name);
  return (
    <Text
      style={{ color: T.accentText, fontWeight: FONT.medium }}
      onPress={() => leaveSheet(() => openRoute(`/library/tags/${tag}?name=${tag}`))}
      suppressHighlighting
      accessibilityRole="link"
    >
      #{name}
    </Text>
  );
}
