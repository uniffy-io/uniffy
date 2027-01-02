import React from "react";
import { StyleSheet, View, useWindowDimensions } from "react-native";
import type { StyleProp, ViewStyle } from "react-native";
import { AirplaneTilt, Warning } from "phosphor-react-native";
import { narrowTitle } from "@features/calendar/calendarLayout";
import type { SerializedEvent } from "@features/calendar/calendarSerializer";
import { eventLook } from "@features/calendar/components/eventLook";
import { AppText } from "@shared/components/AppText";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { SPACE } from "@theme/tokens";
import { TYPE } from "@theme/typography";

const PAD_Y = 6;
const TIGHT_PAD_Y = 2;
// Below this width the start time would leave no room for the title.
const TIME_BESIDE_TITLE = 180;
// Two or three letters of a title in the column of a week.
const NARROWEST_TITLE = 24;
const NARROW_INSET = 6;
const LETTER_WIDTH = 6.5;
// Wider than any column, so a line is never broken and ends at the edge of its box.
const UNBROKEN = 400;
// Leaves a line of the page between an event and the one that follows it.
const GAP = 1;

type EventBlockProps = {
  event: SerializedEvent;
  color: string;
  liveChannelIds: ReadonlySet<string>;
  conflict: boolean;
  top: number;
  height: number;
  left: number;
  width: number;
  onPress: () => void;
};

/**
 * How many text lines an event has room for. The block is as high as the event is long, and a line
 * cut in half reads as a fault. A second line is worth more than the padding.
 */
function fitLines(height: number, fontScale: number): { lines: 1 | 2 | 3; padY: number } {
  const title = TYPE.subhead.lineHeight * fontScale;
  const detail = TYPE.caption.lineHeight * fontScale;
  for (const lines of [3, 2] as const) {
    for (const padY of [PAD_Y, TIGHT_PAD_Y]) {
      if (height - padY * 2 >= title + detail * (lines - 1)) return { lines, padY };
    }
  }
  return { lines: 1, padY: Math.min(PAD_Y, Math.max(0, (height - title) / 2)) };
}

/** The lowest block that still holds its title at this text size. */
export function lowestBlock(fontScale: number): number {
  return Math.ceil(TYPE.subhead.lineHeight * fontScale) + (TIGHT_PAD_Y + GAP) * 2;
}

/** An event on the hours of one day. */
export function EventBlock({
  event,
  color,
  liveChannelIds,
  conflict,
  top,
  height,
  left,
  width,
  onPress,
}: EventBlockProps) {
  const T = useTheme();
  const { fontScale } = useWindowDimensions();
  const look = eventLook(event, color, liveChannelIds, T, conflict);
  const { lines, padY } = fitLines(height - GAP * 2, fontScale);
  const people = event.attendees.map((attendee) => attendee.name).join(", ");
  return (
    <Touch
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={look.spoken}
      style={[
        styles.block,
        { top: top + GAP, height: height - GAP * 2, left, width, backgroundColor: look.fill },
      ]}
    >
      <EventBar color={look.bar} />
      <View style={[styles.text, { paddingVertical: padY }]}>
        <View style={styles.line}>
          {conflict ? <Warning size={14} color={T.red} weight="fill" style={styles.icon} /> : null}
          {look.outOfOffice ? (
            <AirplaneTilt size={16} color={T.textDim} style={styles.icon} />
          ) : null}
          {look.live ? <LiveDot /> : null}
          <AppText
            variant="subhead"
            weight="semibold"
            numberOfLines={1}
            style={[styles.title, { color: look.titleInk }, look.cancelled && styles.struck]}
          >
            {look.title}
          </AppText>
          {lines === 1 && width >= TIME_BESIDE_TITLE ? (
            <AppText variant="caption" tone="secondary" numberOfLines={1} style={styles.time}>
              {event.startTimeFormatted}
            </AppText>
          ) : null}
        </View>
        {lines > 1 ? (
          <AppText variant="caption" tone="secondary" numberOfLines={1}>
            {look.time}
          </AppText>
        ) : null}
        {lines > 2 && (event.location || people) ? (
          <AppText variant="caption" tone="secondary" numberOfLines={1}>
            {event.location || people}
          </AppText>
        ) : null}
      </View>
    </Touch>
  );
}

/** The narrow version for the seven columns of a week. */
export function WeekEventBlock({
  event,
  color,
  liveChannelIds,
  conflict,
  top,
  height,
  left,
  width,
  onPress,
  showTitle,
}: EventBlockProps & { showTitle: boolean }) {
  const T = useTheme();
  const { fontScale } = useWindowDimensions();
  const look = eventLook(event, color, liveChannelIds, T, conflict);
  const line = TYPE.caption.lineHeight * fontScale;
  const inner = height - GAP * 2 - TIGHT_PAD_Y * 2;
  return (
    <Touch
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={look.spoken}
      style={[
        styles.block,
        styles.narrow,
        { top: top + GAP, height: height - GAP * 2, left, width, backgroundColor: look.fill },
        conflict && { borderWidth: 1, borderColor: T.red },
      ]}
    >
      <EventBar color={look.bar} />
      <View style={styles.narrowText}>
        {look.live ? <LiveDot /> : null}
        {showTitle && width >= NARROWEST_TITLE
          ? narrowTitle(
              look.title,
              (width - NARROW_INSET) / (LETTER_WIDTH * fontScale),
              Math.max(1, Math.floor((inner - (look.live ? 10 : 0)) / line)),
            ).map((text, index) => (
              <View key={index} style={styles.narrowLine}>
                <AppText
                  variant="caption"
                  weight="semibold"
                  numberOfLines={1}
                  style={[
                    styles.unbroken,
                    { color: look.titleInk },
                    look.cancelled && styles.struck,
                  ]}
                >
                  {text}
                </AppText>
              </View>
            ))
          : null}
      </View>
    </Touch>
  );
}

export function lowestWeekBlock(fontScale: number): number {
  return Math.ceil(TYPE.caption.lineHeight * fontScale) + (TIGHT_PAD_Y + GAP) * 2;
}

/** A box that follows the finger while an event is made or moved. */
export function DraftBlock({
  title,
  time,
  top,
  height,
  left,
  right,
}: {
  title: string;
  time: string;
  top: number;
  height: number;
  left: number;
  right: number;
}) {
  const T = useTheme();
  return (
    <View
      pointerEvents="none"
      style={[
        styles.block,
        styles.draft,
        { top, height, left, right, backgroundColor: T.accentSoft, borderColor: T.accentText },
      ]}
    >
      <View style={styles.text}>
        <AppText variant="subhead" weight="semibold" numberOfLines={1}>
          {title}
        </AppText>
        <AppText variant="caption" tone="accent" numberOfLines={1}>
          {time}
        </AppText>
      </View>
    </View>
  );
}

export function EventBar({ color, style }: { color: string; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.bar, { backgroundColor: color }, style]} />;
}

export function LiveDot() {
  const T = useTheme();
  return <View style={[styles.live, { backgroundColor: T.green }]} />;
}

const styles = StyleSheet.create({
  block: {
    position: "absolute",
    flexDirection: "row",
    borderRadius: 8,
    borderCurve: "continuous",
    overflow: "hidden",
  },
  narrow: { borderRadius: 6 },
  bar: { width: 3 },
  text: { flex: 1, minWidth: 0, paddingHorizontal: SPACE.sm },
  narrowText: { flex: 1, minWidth: 0, paddingVertical: TIGHT_PAD_Y, paddingLeft: 3 },
  narrowLine: { overflow: "hidden" },
  unbroken: { width: UNBROKEN, maxWidth: UNBROKEN },
  line: { flexDirection: "row", alignItems: "center", gap: 6 },
  icon: { flexShrink: 0 },
  title: { flexShrink: 1 },
  time: { flexGrow: 1, flexShrink: 0, textAlign: "right" },
  struck: { textDecorationLine: "line-through" },
  live: { width: 8, height: 8, borderRadius: 4 },
  draft: { borderWidth: 1.5, paddingVertical: SPACE.xs },
});
