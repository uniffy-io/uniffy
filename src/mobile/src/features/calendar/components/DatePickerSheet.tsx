import React, { useState } from "react";
import { StyleSheet, View } from "react-native";
import { CaretLeft, CaretRight } from "phosphor-react-native";
import { useDateTimePrefs } from "@core/datetimePrefs";
import { buildMonthWeeks } from "@features/calendar/calendarLayout";
import { monthTitle } from "@features/calendar/periodRail";
import { AppText } from "@shared/components/AppText";
import { BottomSheet, SheetDragArea } from "@shared/components/BottomSheet";
import { Button } from "@shared/components/Button";
import { IconButton } from "@shared/components/IconButton";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { parseCalendarDate, startOfToday } from "@shared/lib/dateFormatting";
import { startOfMonth } from "@shared/lib/days";
import { localDayKey } from "@shared/lib/zonedTime";
import { GUTTER, SPACE } from "@theme/tokens";
import { CHROME_MAX_FONT_SCALE } from "@theme/typography";

const CELL_HEIGHT = 48;
const CIRCLE = 40;
// The longest month spans this many weeks. The sheet keeps that height, so it does not jump.
const MOST_WEEKS = 6;

type DatePickerSheetProps = {
  visible: boolean;
  onClose: () => void;
  /** "YYYY-MM-DD" */
  value: string | null;
  /** "YYYY-MM-DD". Days before it cannot be picked. */
  earliest?: string;
  onPick: (date: string) => void;
  /** Left out where a date has to stay. */
  onClear?: () => void;
};

/** One month of days. A tap picks a day and closes the sheet. */
export function DatePickerSheet({
  visible,
  onClose,
  value,
  earliest = "",
  onPick,
  onClear,
}: DatePickerSheetProps) {
  const T = useTheme();
  const { weekStartsOn } = useDateTimePrefs();
  const [month, setMonth] = useState(startOfToday);
  // Every opening starts at the month of the date.
  const [wasVisible, setWasVisible] = useState(false);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible) setMonth(startOfMonth(value ? parseCalendarDate(value) : startOfToday()));
  }
  const todayKey = localDayKey(startOfToday());
  const weeks = buildMonthWeeks(month, weekStartsOn);

  const step = (months: number) =>
    setMonth((current) => new Date(current.getFullYear(), current.getMonth() + months, 1));
  const pick = (date: string) => {
    onPick(date);
    onClose();
  };

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetDragArea>
        <View style={styles.header}>
          <AppText variant="title3" accessibilityRole="header" style={styles.title}>
            {monthTitle(month)}
          </AppText>
          <IconButton icon={CaretLeft} label="Previous month" onPress={() => step(-1)} />
          <IconButton icon={CaretRight} label="Next month" onPress={() => step(1)} />
        </View>
      </SheetDragArea>
      <View style={styles.month}>
        <View style={styles.week}>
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
        <View style={styles.weeks}>
          {weeks.map((week) => (
            <View key={localDayKey(week[0].date)} style={styles.week}>
              {week.map(({ date, inMonth }) => {
                const key = localDayKey(date);
                const selected = key === value;
                const isToday = key === todayKey;
                const tooEarly = key < earliest;
                return (
                  <Touch
                    key={key}
                    onPress={() => pick(key)}
                    disabled={tooEarly}
                    accessibilityRole="button"
                    accessibilityState={{ selected, disabled: tooEarly }}
                    accessibilityLabel={date.toLocaleDateString(undefined, {
                      weekday: "long",
                      month: "long",
                      day: "numeric",
                      year: "numeric",
                    })}
                    style={styles.cell}
                  >
                    <View style={[styles.circle, selected && { backgroundColor: T.accent }]}>
                      <AppText
                        weight={selected || isToday ? "semibold" : undefined}
                        maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
                        style={{
                          color: selected
                            ? T.onAccent
                            : tooEarly
                              ? T.textFaint
                              : isToday
                                ? T.accentText
                                : inMonth
                                  ? T.text
                                  : T.textDim,
                        }}
                      >
                        {date.getDate()}
                      </AppText>
                    </View>
                  </Touch>
                );
              })}
            </View>
          ))}
        </View>
      </View>
      <View style={styles.footer}>
        <Button
          kind="secondary"
          label="Today"
          disabled={todayKey < earliest}
          onPress={() => pick(todayKey)}
          style={styles.action}
        />
        {onClear ? (
          <Button
            kind="secondary"
            label="Clear"
            disabled={!value}
            onPress={() => {
              onClear();
              onClose();
            }}
            style={styles.action}
          />
        ) : null}
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: GUTTER,
    paddingRight: SPACE.xs,
  },
  title: { flex: 1 },
  month: { paddingHorizontal: SPACE.sm },
  week: { flexDirection: "row" },
  weekday: { flex: 1, textAlign: "center", paddingVertical: SPACE.xs },
  weeks: { minHeight: MOST_WEEKS * CELL_HEIGHT },
  cell: { flex: 1, height: CELL_HEIGHT, alignItems: "center", justifyContent: "center" },
  circle: {
    width: CIRCLE,
    height: CIRCLE,
    borderRadius: CIRCLE / 2,
    alignItems: "center",
    justifyContent: "center",
  },
  footer: { flexDirection: "row", gap: SPACE.sm, paddingHorizontal: GUTTER, paddingTop: SPACE.sm },
  action: { flex: 1 },
});
