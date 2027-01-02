import React from "react";
import { StyleSheet, View } from "react-native";
import { useTheme } from "@shared/hooks/useTheme";
import { useStoreValue } from "@shared/lib/valueStore";
import type { ValueStore } from "@shared/lib/valueStore";

/** Lies behind a message and lights up when a jump ends at it. */
export function JumpLight({
  lit,
  messageId,
}: {
  lit: ValueStore<string | null>;
  messageId: string;
}) {
  const T = useTheme();
  if (useStoreValue(lit) !== messageId) return null;
  return (
    <View
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, { backgroundColor: T.accentSoft }]}
    />
  );
}
