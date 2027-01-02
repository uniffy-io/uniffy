import React from "react";
import { StyleSheet, View } from "react-native";
import { AppText } from "@shared/components/AppText";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { SPACE } from "@theme/tokens";
import { CHROME_MAX_FONT_SCALE } from "@theme/typography";
import { formatMinutes } from "@features/projects/timeFormatting";
import {
  dayOfMonth,
  formatDayLong,
  isDayDone,
  offLabel,
  weekdayShort,
} from "@features/projects/timeWeek";
import type { DayRequirement } from "@features/projects/timeWeek";

/** "1.5h": seven days share the width of a phone, and "10h 30m" does not fit into one. */
function shortHours(minutes: number): string {
  if (minutes < 60) return `${minutes}m`;
  return `${Math.round(minutes / 6) / 10}h`;
}

type WeekStripProps = {
  days: string[];
  selected: string;
  today: string;
  totals: Record<string, number>;
  requirements: Record<string, DayRequirement>;
  onSelect: (day: string) => void;
};

/** The seven days of a week with the hours of each, one of them open below. */
export function WeekStrip({
  days,
  selected,
  today,
  totals,
  requirements,
  onSelect,
}: WeekStripProps) {
  const T = useTheme();
  return (
    <View style={styles.strip}>
      {days.map((day) => {
        const { required, off } = requirements[day];
        const minutes = totals[day];
        const away = offLabel(required, off);
        const open = day === selected;
        const ink = open ? T.onAccent : day === today ? T.accentText : T.text;
        const hours = minutes > 0 ? shortHours(minutes) : away === "off" ? "off" : null;
        return (
          <Touch
            key={day}
            style={styles.day}
            onPress={() => onSelect(day)}
            accessibilityRole="button"
            accessibilityLabel={[formatDayLong(day), away, formatMinutes(minutes)]
              .filter(Boolean)
              .join(", ")}
            accessibilityState={{ selected: open }}
            testID={`week-day-${day}`}
          >
            <View style={[styles.pill, open && { backgroundColor: T.accent }]}>
              <AppText
                variant="caption"
                maxFontSizeMultiplier={1.2}
                style={{ color: open ? T.onAccent : day === today ? T.accentText : T.textDim }}
              >
                {weekdayShort(day)}
              </AppText>
              <AppText variant="headline" maxFontSizeMultiplier={1.2} style={{ color: ink }}>
                {dayOfMonth(day)}
              </AppText>
            </View>
            <AppText
              variant="caption"
              numberOfLines={1}
              maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
              tone={isDayDone(minutes, required) ? "success" : "secondary"}
            >
              {hours ?? (required > 0 ? "0h" : "-")}
            </AppText>
          </Touch>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  strip: { flexDirection: "row", paddingHorizontal: SPACE.sm },
  day: { flex: 1, alignItems: "center", gap: SPACE.xs, borderRadius: 14 },
  pill: {
    width: 44,
    height: 52,
    borderRadius: 14,
    borderCurve: "continuous",
    alignItems: "center",
    justifyContent: "center",
  },
});
