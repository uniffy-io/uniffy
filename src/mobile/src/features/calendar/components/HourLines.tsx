import React from "react";
import { StyleSheet, View } from "react-native";
import {
  HOUR_COLUMN,
  HOUR_HEIGHT,
  hourLabel,
  minutesToOffset,
} from "@features/calendar/calendarLayout";
import { AppText } from "@shared/components/AppText";
import { useTheme } from "@shared/hooks/useTheme";
import { SPACE } from "@theme/tokens";
import { CHROME_MAX_FONT_SCALE } from "@theme/typography";

const HOURS = Array.from({ length: 25 }, (_, hour) => hour);
const LABEL_HALF = 8;
const DOT = 9;

/** The hours of a day with a line for each. */
export function HourLines({ nowMin }: { nowMin?: number }) {
  const T = useTheme();
  return HOURS.map((hour) => {
    const top = hour * HOUR_HEIGHT;
    // Close to the full hour both labels would print on top of each other, and the clock wins.
    const covered =
      nowMin !== undefined && Math.abs(top - minutesToOffset(nowMin)) < LABEL_HALF * 2;
    return (
      <React.Fragment key={hour}>
        {covered || hour === 0 ? null : <HourLabel top={top}>{hourLabel(hour)}</HourLabel>}
        <View style={[styles.line, { top, backgroundColor: T.border }]} />
      </React.Fragment>
    );
  });
}

function HourLabel({
  top,
  now = false,
  children,
}: {
  top: number;
  now?: boolean;
  children: string;
}) {
  return (
    <AppText
      variant="caption"
      tone={now ? "danger" : "secondary"}
      weight={now ? "semibold" : "regular"}
      numberOfLines={1}
      adjustsFontSizeToFit
      minimumFontScale={0.75}
      maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
      style={[styles.label, { top: top - LABEL_HALF }]}
    >
      {children}
    </AppText>
  );
}

/**
 * The time of day across the grid. In a week it is strong on today, `column`, and faint on the
 * other days.
 */
export function NowLine({
  nowMin,
  column,
}: {
  nowMin: number;
  column?: { left: number; width: number };
}) {
  const T = useTheme();
  const top = minutesToOffset(nowMin);
  const span = column ?? { left: HOUR_COLUMN, right: 0 };
  const start = column?.left ?? HOUR_COLUMN;
  const hour = Math.floor(nowMin / 60) % 12 || 12;
  return (
    <>
      <HourLabel top={top} now>
        {`${hour}:${String(nowMin % 60).padStart(2, "0")}`}
      </HourLabel>
      {column ? <View style={[styles.line, { top, backgroundColor: T.red }]} /> : null}
      <View
        pointerEvents="none"
        style={[styles.now, span, { top: top - 1, backgroundColor: T.red }]}
      />
      <View
        pointerEvents="none"
        style={[styles.dot, { top: top - DOT / 2, left: start - DOT / 2, backgroundColor: T.red }]}
      />
    </>
  );
}

const styles = StyleSheet.create({
  label: { position: "absolute", left: 0, width: HOUR_COLUMN - SPACE.sm, textAlign: "right" },
  line: {
    position: "absolute",
    left: HOUR_COLUMN,
    right: 0,
    height: StyleSheet.hairlineWidth,
  },
  now: { position: "absolute", height: 2 },
  dot: { position: "absolute", width: DOT, height: DOT, borderRadius: DOT / 2 },
});
