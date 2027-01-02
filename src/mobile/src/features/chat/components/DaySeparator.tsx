import React from "react";
import { StyleSheet, View } from "react-native";
import { AppText } from "@shared/components/AppText";
import { useTheme } from "@shared/hooks/useTheme";
import { GUTTER, SPACE } from "@theme/tokens";

type DaySeparatorProps = {
  label: string;
  /** `unread` marks where the reader left off. */
  tone?: "day" | "unread";
};

/** A line across the transcript with a word in it: a day, new messages, the replies of a thread. */
export function DaySeparator({ label, tone = "day" }: DaySeparatorProps) {
  const T = useTheme();
  const unread = tone === "unread";
  const line = { backgroundColor: unread ? T.red : T.border };
  return (
    <View style={styles.row} accessibilityRole="header">
      <View style={[styles.line, line]} />
      <AppText variant="footnote" weight="semibold" tone={unread ? "danger" : "secondary"}>
        {label}
      </AppText>
      <View style={[styles.line, line]} />
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.md,
    paddingHorizontal: GUTTER,
    paddingTop: SPACE.lg,
  },
  line: { flex: 1, height: StyleSheet.hairlineWidth },
});
