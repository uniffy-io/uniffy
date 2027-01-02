import React, { useEffect, useMemo, useRef, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import {
  GRID_HEIGHT,
  HOUR_COLUMN,
  HOUR_HEIGHT,
  layoutAllDayBars,
  layoutTimedEvents,
  minutesToOffset,
  openingHour,
} from "@features/calendar/calendarLayout";
import { AllDayEventChip } from "@features/calendar/components/AllDayEventChip";
import type { GridProps } from "@features/calendar/components/DayGrid";
import { WeekEventBlock, lowestWeekBlock } from "@features/calendar/components/EventBlock";
import { HourLines, NowLine } from "@features/calendar/components/HourLines";
import { AppText } from "@shared/components/AppText";
import { Touch } from "@shared/components/Touch";
import { useBottomInset } from "@shared/navigation/barInsets";
import { useTheme } from "@shared/hooks/useTheme";
import { isSameDay } from "@shared/lib/days";
import { localDayKey } from "@shared/lib/zonedTime";
import { SPACE } from "@theme/tokens";
import { CHROME_MAX_FONT_SCALE } from "@theme/typography";

const ALL_DAY_ROW = 24;
const GRID_TOP = SPACE.md;
const DAY_CIRCLE = 30;

export function WeekGrid({
  days,
  today,
  nowMin,
  scrollKey,
  events,
  colorOf,
  countsAsConflict,
  liveChannelIds,
  onDayPress,
  onEventPress,
  refresh,
}: GridProps & {
  days: Date[];
  today: Date;
  nowMin: number;
  /** Scrolls to the first event again when it changes. */
  scrollKey: number;
  onDayPress: (day: Date) => void;
}) {
  const T = useTheme();
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const bottomInset = useBottomInset();
  const dayWidth = (windowWidth - HOUR_COLUMN) / 7;
  const todayIndex = days.findIndex((day) => isSameDay(day, today));

  const blocks = useMemo(() => {
    const lowest = lowestWeekBlock(fontScale);
    return days.flatMap((day, dayIndex) =>
      layoutTimedEvents(events, localDayKey(day), countsAsConflict).map((block) => {
        const column = dayWidth / block.colCount;
        return {
          ...block,
          key: `${block.event.id}:${dayIndex}`,
          top: minutesToOffset(block.startMin),
          height: Math.max(minutesToOffset(block.endMin - block.startMin), lowest),
          left: HOUR_COLUMN + dayIndex * dayWidth + block.colIndex * column + 1,
          width: column - 2,
        };
      }),
    );
  }, [events, days, dayWidth, countsAsConflict, fontScale]);
  const allDay = useMemo(() => layoutAllDayBars(events, days.map(localDayKey)), [events, days]);

  const scroller = useRef<ScrollView>(null);
  const opening = openingHour(blocks) * HOUR_HEIGHT;
  const [start] = useState({ x: 0, y: opening });
  const latestOpening = useRef(opening);
  useEffect(() => {
    latestOpening.current = opening;
  });
  useEffect(() => {
    const timer = setTimeout(
      () => scroller.current?.scrollTo({ y: latestOpening.current, animated: scrollKey > 0 }),
      0,
    );
    return () => clearTimeout(timer);
  }, [scrollKey]);

  return (
    <View style={styles.fill}>
      <View style={[styles.header, { borderBottomColor: T.border }]}>
        <View style={styles.days}>
          {days.map((day) => {
            const isToday = isSameDay(day, today);
            return (
              <Touch
                key={localDayKey(day)}
                style={styles.day}
                onPress={() => onDayPress(day)}
                accessibilityRole="button"
                accessibilityLabel={day.toLocaleDateString(undefined, {
                  weekday: "long",
                  month: "long",
                  day: "numeric",
                })}
                accessibilityHint="Opens the day"
              >
                <AppText
                  variant="caption"
                  tone={isToday ? "accent" : "secondary"}
                  numberOfLines={1}
                  maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
                >
                  {day.toLocaleDateString(undefined, { weekday: "short" })}
                </AppText>
                <View style={[styles.circle, isToday && { backgroundColor: T.accent }]}>
                  <AppText
                    variant="headline"
                    maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
                    style={{ color: isToday ? T.onAccent : T.text }}
                  >
                    {day.getDate()}
                  </AppText>
                </View>
              </Touch>
            );
          })}
        </View>
        {allDay.rowCount > 0 ? (
          <View style={{ height: allDay.rowCount * ALL_DAY_ROW + SPACE.xs }}>
            <AppText
              variant="caption"
              tone="secondary"
              weight="regular"
              numberOfLines={1}
              maxFontSizeMultiplier={1}
              style={styles.allDayLabel}
            >
              All day
            </AppText>
            {allDay.bars.map(({ event, startCol, endCol, row }) => (
              <AllDayEventChip
                key={event.id}
                compact
                event={event}
                color={colorOf(event)}
                liveChannelIds={liveChannelIds}
                onPress={() => onEventPress(event.id)}
                style={{
                  position: "absolute",
                  top: row * ALL_DAY_ROW,
                  height: ALL_DAY_ROW - 2,
                  left: HOUR_COLUMN + startCol * dayWidth + 1,
                  width: (endCol - startCol + 1) * dayWidth - 2,
                }}
              />
            ))}
          </View>
        ) : null}
      </View>

      <ScrollView
        ref={scroller}
        contentOffset={start}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingTop: GRID_TOP, paddingBottom: bottomInset }}
        refreshControl={
          <RefreshControl {...refresh} tintColor={T.textDim} colors={[T.accentText]} />
        }
      >
        <View style={styles.grid}>
          <HourLines nowMin={todayIndex >= 0 ? nowMin : undefined} />
          {days.map((day, index) => (
            <View
              key={localDayKey(day)}
              style={[
                styles.dayLine,
                { left: HOUR_COLUMN + index * dayWidth, backgroundColor: T.border },
              ]}
            />
          ))}
          {blocks.map((block) => (
            <WeekEventBlock
              key={block.key}
              event={block.event}
              color={colorOf(block.event)}
              liveChannelIds={liveChannelIds}
              conflict={block.conflict}
              top={block.top}
              height={block.height}
              left={block.left}
              width={block.width}
              showTitle={block.startsHere}
              onPress={() => onEventPress(block.event.id)}
            />
          ))}
          {todayIndex >= 0 ? (
            <NowLine
              nowMin={nowMin}
              column={{ left: HOUR_COLUMN + todayIndex * dayWidth, width: dayWidth }}
            />
          ) : null}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  header: { borderBottomWidth: StyleSheet.hairlineWidth },
  days: { flexDirection: "row", paddingLeft: HOUR_COLUMN },
  day: { flex: 1, alignItems: "center", justifyContent: "center", minHeight: 52, gap: 1 },
  circle: {
    minWidth: DAY_CIRCLE,
    height: DAY_CIRCLE,
    borderRadius: DAY_CIRCLE / 2,
    alignItems: "center",
    justifyContent: "center",
  },
  allDayLabel: {
    position: "absolute",
    left: 0,
    top: 3,
    width: HOUR_COLUMN - SPACE.sm,
    textAlign: "right",
  },
  grid: { height: GRID_HEIGHT },
  dayLine: { position: "absolute", top: 0, bottom: 0, width: StyleSheet.hairlineWidth },
});
