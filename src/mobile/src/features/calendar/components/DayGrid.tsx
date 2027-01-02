import React, { useEffect, useMemo, useRef, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import {
  GRID_HEIGHT,
  HOUR_COLUMN,
  HOUR_HEIGHT,
  layoutTimedEvents,
  minutesToOffset,
  openingHour,
} from "@features/calendar/calendarLayout";
import type { SerializedEvent } from "@features/calendar/calendarSerializer";
import { AllDayEventChip } from "@features/calendar/components/AllDayEventChip";
import { DraftBlock, EventBlock, lowestBlock } from "@features/calendar/components/EventBlock";
import { HourLines, NowLine } from "@features/calendar/components/HourLines";
import { useDayDrag } from "@features/calendar/components/useDayDrag";
import type { Refresh } from "@shared/components/scrollInsets";
import { useBottomInset } from "@shared/navigation/barInsets";
import { useTheme } from "@shared/hooks/useTheme";
import { GUTTER, SPACE } from "@theme/tokens";

const EVENTS_LEFT = HOUR_COLUMN + SPACE.xs;
const EVENTS_RIGHT = SPACE.sm;
const COLUMN_GAP = 2;
const GRID_TOP = SPACE.md;
// Three chips and a half, so it shows that more of them wait below.
const ALL_DAY_MAX_HEIGHT = 128;

export type GridProps = {
  events: SerializedEvent[];
  colorOf: (event: SerializedEvent) => string;
  countsAsConflict: (event: SerializedEvent) => boolean;
  liveChannelIds: ReadonlySet<string>;
  onEventPress: (id: string) => void;
  refresh: Refresh;
};

export function DayGrid({
  dayKey,
  nowMin,
  scrollKey,
  events,
  colorOf,
  countsAsConflict,
  liveChannelIds,
  onEventPress,
  refresh,
}: GridProps & {
  dayKey: string;
  /** Minutes since midnight, only on the day that is today. */
  nowMin?: number;
  /** Scrolls to the hour of the day again when it changes. */
  scrollKey: number;
}) {
  const T = useTheme();
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const bottomInset = useBottomInset();
  const allDay = events.filter((event) => event.isAllDay);

  const blocks = useMemo(() => {
    const room = windowWidth - EVENTS_LEFT - EVENTS_RIGHT;
    const lowest = lowestBlock(fontScale);
    return layoutTimedEvents(events, dayKey, countsAsConflict).map((block) => {
      const column = room / block.colCount;
      return {
        ...block,
        top: minutesToOffset(block.startMin),
        height: Math.max(minutesToOffset(block.endMin - block.startMin), lowest),
        left: EVENTS_LEFT + block.colIndex * column,
        width: column - (block.colCount > 1 ? COLUMN_GAP : 0),
      };
    });
  }, [events, dayKey, countsAsConflict, windowWidth, fontScale]);

  const { gesture, draft, sheet } = useDayDrag(
    dayKey,
    (x, y) =>
      blocks.find(
        (block) =>
          y >= block.top &&
          y <= block.top + block.height &&
          x >= block.left &&
          x <= block.left + block.width,
      )?.event,
  );

  const scroller = useRef<ScrollView>(null);
  const opening = openingHour(blocks, nowMin) * HOUR_HEIGHT;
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
  }, [dayKey, scrollKey]);

  return (
    <View style={styles.fill}>
      {allDay.length > 0 ? (
        <ScrollView
          style={[styles.allDay, { borderBottomColor: T.border }]}
          contentContainerStyle={styles.allDayContent}
        >
          {allDay.map((event) => (
            <AllDayEventChip
              key={event.id}
              event={event}
              color={colorOf(event)}
              liveChannelIds={liveChannelIds}
              onPress={() => onEventPress(event.id)}
            />
          ))}
        </ScrollView>
      ) : null}
      <ScrollView
        ref={scroller}
        contentOffset={start}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingTop: GRID_TOP, paddingBottom: bottomInset }}
        scrollEnabled={draft === null}
        refreshControl={
          <RefreshControl {...refresh} tintColor={T.textDim} colors={[T.accentText]} />
        }
      >
        <GestureDetector gesture={gesture}>
          <View style={styles.grid}>
            <HourLines nowMin={nowMin} />
            {blocks.map((block) => (
              <EventBlock
                key={block.event.id}
                event={block.event}
                color={colorOf(block.event)}
                liveChannelIds={liveChannelIds}
                conflict={block.conflict}
                top={block.top}
                height={block.height}
                left={block.left}
                width={block.width}
                onPress={() => onEventPress(block.event.id)}
              />
            ))}
            {nowMin === undefined ? null : <NowLine nowMin={nowMin} />}
            {draft ? (
              <DraftBlock
                title={draft.event?.title ?? "New event"}
                time={draft.time}
                top={minutesToOffset(draft.startMin)}
                height={Math.max(
                  minutesToOffset(draft.endMin - draft.startMin),
                  lowestBlock(fontScale),
                )}
                left={EVENTS_LEFT}
                right={EVENTS_RIGHT}
              />
            ) : null}
          </View>
        </GestureDetector>
      </ScrollView>
      {sheet}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  allDay: {
    flexGrow: 0,
    flexShrink: 0,
    maxHeight: ALL_DAY_MAX_HEIGHT,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  allDayContent: { gap: SPACE.xs, paddingHorizontal: GUTTER, paddingVertical: SPACE.sm },
  grid: { height: GRID_HEIGHT },
});
