import React from "react";
import { StyleSheet, View } from "react-native";
import { AppText } from "@shared/components/AppText";
import { GUTTER, SPACE } from "@theme/tokens";
import { formatMinutes } from "@features/projects/timeFormatting";
import { formatDayLong, isDayDone, offLabel } from "@features/projects/timeWeek";
import type { DayRequirement } from "@features/projects/timeWeek";

function requirementNote({ required, off }: DayRequirement): string {
  const away = offLabel(required, off);
  if (away === "off") return "Day off";
  if (away === "half day") return `Half day, ${formatMinutes(required)} required`;
  return required > 0 ? `${formatMinutes(required)} required` : "No hours required";
}

/** Names a day above its time entries, with what was logged and what it asks for. */
export function DayHeader({
  day,
  minutes,
  requirement,
  testID,
}: {
  day: string;
  minutes: number;
  requirement: DayRequirement;
  testID?: string;
}) {
  return (
    <View style={styles.row} accessibilityRole="header">
      <View style={styles.text}>
        <AppText variant="headline">{formatDayLong(day)}</AppText>
        <AppText variant="footnote" tone="secondary">
          {requirementNote(requirement)}
        </AppText>
      </View>
      <AppText
        variant="headline"
        tone={isDayDone(minutes, requirement.required) ? "success" : "primary"}
        testID={testID}
      >
        {formatMinutes(minutes)}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.md,
    paddingHorizontal: GUTTER,
    paddingBottom: SPACE.xs,
  },
  text: { flex: 1, minWidth: 0 },
});
