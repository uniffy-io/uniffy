import React from "react";
import { StyleSheet, View } from "react-native";
import { AppText } from "@shared/components/AppText";
import { Touch } from "@shared/components/Touch";
import { perPlatform } from "@theme/platform";
import { GUTTER, SPACE, TOUCH } from "@theme/tokens";
import { TYPE } from "@theme/typography";

const SLOP = (perPlatform(TOUCH) - TYPE.footnote.lineHeight) / 2;

type ListNoteProps = {
  text: string;
  tone?: "secondary" | "danger";
  action?: { label: string; onPress: () => void };
  testID?: string;
};

/** One line about the list below it: how many tasks match, or that they may be out of date. */
export function ListNote({ text, tone = "secondary", action, testID }: ListNoteProps) {
  return (
    <View style={styles.note}>
      <AppText variant="footnote" tone={tone} style={styles.text} testID={testID}>
        {text}
      </AppText>
      {action ? (
        <Touch
          onPress={action.onPress}
          accessibilityRole="button"
          hitSlop={{ top: SLOP, bottom: SLOP, left: SPACE.md, right: GUTTER }}
        >
          <AppText variant="footnote" tone="accent" weight="semibold">
            {action.label}
          </AppText>
        </Touch>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  note: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.md,
    paddingHorizontal: GUTTER,
    paddingVertical: SPACE.sm,
  },
  text: { flex: 1 },
});
