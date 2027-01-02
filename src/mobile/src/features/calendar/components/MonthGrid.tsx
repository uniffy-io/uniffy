import React, { useMemo, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import {
  buildMonthWeeks,
  dayHasConflict,
  groupEventsByDay,
} from "@features/calendar/calendarLayout";
import type { SerializedEvent } from "@features/calendar/calendarSerializer";
import type { GridProps } from "@features/calendar/components/DayGrid";
import { eventLook } from "@features/calendar/components/eventLook";
import { AppText } from "@shared/components/AppText";
import { Touch } from "@shared/components/Touch";
import { useBottomInset } from "@shared/navigation/barInsets";
import { useTheme } from "@shared/hooks/useTheme";
import { isSameDay } from "@shared/lib/days";
import { localDayKey } from "@shared/lib/zonedTime";
import type { WeekStartDay } from "@core/datetimePrefs";
import { SPACE } from "@theme/tokens";
import { CHROME_MAX_FONT_SCALE, TYPE } from "@theme/typography";

const MAX_LINES = 3;
const MAX_DOTS = 4;
const NUMBER_SIZE = 28;
const LINE_GAP = 2;
const CELL_PAD = SPACE.xs;
const LOWEST_CELL = 64;
const EDGE = SPACE.xs;

export function MonthGrid({
  month,
  today,
  weekStartsOn,
  events,
  colorOf,
  countsAsConflict,
  liveChannelIds,
  onDayPress,
  refresh,
}: Omit<GridProps, "onEventPress"> & {
  month: Date;
  today: Date;
  weekStartsOn: WeekStartDay;
  onDayPress: (day: Date) => void;
}) {
  const T = useTheme();
  const bottomInset = useBottomInset(SPACE.sm);
  const { fontScale } = useWindowDimensions();
  const [height, setHeight] = useState(0);
  const weeks = useMemo(() => buildMonthWeeks(month, weekStartsOn), [month, weekStartsOn]);
  const byDay = useMemo(() => groupEventsByDay(events), [events]);

  const line = TYPE.caption.lineHeight * Math.min(fontScale, CHROME_MAX_FONT_SCALE) + LINE_GAP;
  const cellHeight = Math.max(LOWEST_CELL, Math.floor((height - bottomInset) / weeks.length));
  // The titles and the count of the rest need their room, or the day shows dots.
  const fitsTitles = cellHeight >= NUMBER_SIZE + CELL_PAD * 2 + line * (MAX_LINES + 1);

  return (
    <View style={styles.fill}>
      <View style={[styles.weekdays, { borderBottomColor: T.border }]}>
        {weeks[0].map(({ date }) => (
          <AppText
            key={date.getDay()}
            variant="caption"
            tone="secondary"
            numberOfLines={1}
            maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
            style={styles.weekday}
          >
            {date.toLocaleDateString(undefined, { weekday: "short" })}
          </AppText>
        ))}
      </View>
      <ScrollView
        showsVerticalScrollIndicator={false}
        onLayout={(event) => setHeight(event.nativeEvent.layout.height)}
        contentContainerStyle={{ paddingBottom: bottomInset }}
        refreshControl={
          <RefreshControl {...refresh} tintColor={T.textDim} colors={[T.accentText]} />
        }
      >
        {height > 0
          ? weeks.map((week) => (
              <View
                key={localDayKey(week[0].date)}
                style={[styles.week, { height: cellHeight, borderBottomColor: T.border }]}
              >
                {week.map(({ date, inMonth }) => {
                  const dayEvents = byDay.get(localDayKey(date)) ?? [];
                  const conflict = dayHasConflict(dayEvents, countsAsConflict);
                  const isToday = isSameDay(date, today);
                  return (
                    <Touch
                      key={localDayKey(date)}
                      onPress={() => onDayPress(date)}
                      accessibilityRole="button"
                      accessibilityLabel={spokenDay(date, dayEvents.length, conflict)}
                      accessibilityHint="Opens the day"
                      style={styles.cell}
                    >
                      <View style={styles.numberRow}>
                        <View style={[styles.number, isToday && { backgroundColor: T.accent }]}>
                          <AppText
                            variant="subhead"
                            weight={isToday ? "semibold" : inMonth ? "medium" : "regular"}
                            maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
                            style={{ color: isToday ? T.onAccent : inMonth ? T.text : T.textDim }}
                          >
                            {date.getDate()}
                          </AppText>
                        </View>
                        {conflict ? (
                          <View style={[styles.conflict, { backgroundColor: T.red }]} />
                        ) : null}
                      </View>
                      {fitsTitles ? (
                        <DayTitles
                          events={dayEvents}
                          colorOf={colorOf}
                          liveChannelIds={liveChannelIds}
                        />
                      ) : (
                        <DayDots events={dayEvents} colorOf={colorOf} />
                      )}
                    </Touch>
                  );
                })}
              </View>
            ))
          : null}
      </ScrollView>
    </View>
  );
}

function spokenDay(date: Date, count: number, conflict: boolean): string {
  const day = date.toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
  });
  const amount = count === 0 ? "no events" : count === 1 ? "1 event" : `${count} events`;
  return [day, amount, conflict && "events overlap"].filter(Boolean).join(", ");
}

function DayTitles({
  events,
  colorOf,
  liveChannelIds,
}: Pick<GridProps, "events" | "colorOf" | "liveChannelIds">) {
  const T = useTheme();
  const rest = events.length - MAX_LINES;
  return (
    <View style={styles.titles}>
      {events.slice(0, MAX_LINES).map((event) => {
        const look = eventLook(event, colorOf(event), liveChannelIds, T);
        return (
          <View key={event.id} style={[styles.title, { backgroundColor: look.fill }]}>
            <View style={[styles.titleBar, { backgroundColor: look.live ? T.green : look.bar }]} />
            <AppText
              variant="caption"
              numberOfLines={1}
              ellipsizeMode="clip"
              maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
              style={[styles.titleText, { color: look.titleInk }, look.cancelled && styles.struck]}
            >
              {look.title}
            </AppText>
          </View>
        );
      })}
      {rest > 0 ? (
        <AppText
          variant="caption"
          tone="secondary"
          maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
          style={styles.rest}
        >
          {`+${rest}`}
        </AppText>
      ) : null}
    </View>
  );
}

function DayDots({
  events,
  colorOf,
}: {
  events: SerializedEvent[];
  colorOf: GridProps["colorOf"];
}) {
  return (
    <View style={styles.dots}>
      {events.slice(0, MAX_DOTS).map((event) => (
        <View key={event.id} style={[styles.dot, { backgroundColor: colorOf(event) }]} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  weekdays: {
    paddingHorizontal: EDGE,
    flexDirection: "row",
    alignItems: "center",
    minHeight: 28,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  weekday: { flex: 1, textAlign: "center" },
  week: {
    flexDirection: "row",
    paddingHorizontal: EDGE,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  cell: {
    flex: 1,
    minWidth: 0,
    paddingVertical: CELL_PAD,
    paddingHorizontal: 1,
    overflow: "hidden",
  },
  numberRow: { alignItems: "center" },
  number: {
    minWidth: NUMBER_SIZE,
    height: NUMBER_SIZE,
    borderRadius: NUMBER_SIZE / 2,
    alignItems: "center",
    justifyContent: "center",
  },
  conflict: { position: "absolute", top: 2, right: 4, width: 7, height: 7, borderRadius: 3.5 },
  titles: { gap: LINE_GAP, marginTop: LINE_GAP },
  title: { flexDirection: "row", borderRadius: 4, overflow: "hidden" },
  titleBar: { width: 3 },
  titleText: { flex: 1, paddingLeft: 3 },
  struck: { textDecorationLine: "line-through" },
  rest: { textAlign: "center" },
  dots: { flexDirection: "row", justifyContent: "center", gap: 3, marginTop: SPACE.xs },
  dot: { width: 7, height: 7, borderRadius: 3.5 },
});
