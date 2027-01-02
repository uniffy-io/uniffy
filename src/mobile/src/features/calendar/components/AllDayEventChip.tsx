import React from "react";
import { StyleSheet } from "react-native";
import type { StyleProp, ViewStyle } from "react-native";
import { AirplaneTilt } from "phosphor-react-native";
import type { SerializedEvent } from "@features/calendar/calendarSerializer";
import { EventBar, LiveDot } from "@features/calendar/components/EventBlock";
import { eventLook } from "@features/calendar/components/eventLook";
import { AppText } from "@shared/components/AppText";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { SPACE } from "@theme/tokens";

/** An event without a time, above the hours of a day or a week. `compact` is the size for a week. */
export function AllDayEventChip({
  event,
  color,
  liveChannelIds,
  onPress,
  compact = false,
  style,
}: {
  event: SerializedEvent;
  color: string;
  liveChannelIds: ReadonlySet<string>;
  onPress: () => void;
  compact?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const T = useTheme();
  const look = eventLook(event, color, liveChannelIds, T);
  return (
    <Touch
      style={[styles.chip, compact && styles.compact, { backgroundColor: look.fill }, style]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={look.spoken}
    >
      <EventBar color={look.bar} style={styles.bar} />
      {look.outOfOffice ? <AirplaneTilt size={compact ? 12 : 16} color={T.textDim} /> : null}
      {look.live ? <LiveDot /> : null}
      <AppText
        variant={compact ? "caption" : "subhead"}
        weight="semibold"
        numberOfLines={1}
        style={[styles.title, { color: look.titleInk }, look.cancelled && styles.struck]}
      >
        {look.title}
      </AppText>
    </Touch>
  );
}

const styles = StyleSheet.create({
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 32,
    paddingRight: SPACE.sm,
    borderRadius: 8,
    borderCurve: "continuous",
    overflow: "hidden",
  },
  compact: { gap: SPACE.xs, minHeight: 0, paddingRight: SPACE.xs, borderRadius: 6 },
  bar: { alignSelf: "stretch" },
  title: { flexShrink: 1 },
  struck: { textDecorationLine: "line-through" },
});
