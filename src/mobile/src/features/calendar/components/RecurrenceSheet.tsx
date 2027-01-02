import React, { useState } from "react";
import { StyleSheet, View } from "react-native";
import type { SerializedRecurrence } from "@features/calendar/calendarSerializer";
import { DateRow } from "@features/calendar/components/DateRow";
import { recurrenceLabel } from "@features/calendar/eventDisplay";
import { dayOfMonth, endDateOn, ruleWithPattern } from "@features/calendar/recurrenceRule";
import { BottomSheet } from "@shared/components/BottomSheet";
import { ListGroup } from "@shared/components/ListGroup";
import { NumberField } from "@shared/components/NumberField";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetScroll } from "@shared/components/SheetScroll";
import { SheetChip, SheetSection } from "@shared/components/SheetSection";
import { zonedDayKey } from "@shared/lib/zonedTime";
import { GUTTER, SPACE } from "@theme/tokens";

const PATTERNS = [
  { value: "NONE", label: "Never" },
  { value: "DAILY", label: "Daily" },
  { value: "WEEKLY", label: "Weekly" },
  { value: "BIWEEKLY", label: "Every 2 weeks" },
  { value: "MONTHLY", label: "Monthly" },
  { value: "YEARLY", label: "Yearly" },
];

const DAYS = [
  { value: "monday", label: "Mon" },
  { value: "tuesday", label: "Tue" },
  { value: "wednesday", label: "Wed" },
  { value: "thursday", label: "Thu" },
  { value: "friday", label: "Fri" },
  { value: "saturday", label: "Sat" },
  { value: "sunday", label: "Sun" },
];

const UNIT: Record<string, string> = {
  DAILY: "day",
  WEEKLY: "week",
  MONTHLY: "month",
  YEARLY: "year",
};

const ENDS = [
  { value: "never", label: "Never" },
  { value: "after", label: "After a number of times" },
  { value: "on_date", label: "On a date" },
] as const;
type EndCondition = (typeof ENDS)[number]["value"];

const DEFAULT_TIMES = 10;

const counted = (unit: string, count: number) => (count === 1 ? unit : `${unit}s`);

function endConditionOf(rule: SerializedRecurrence | undefined): EndCondition {
  if (rule?.maxOccurrences) return "after";
  return rule?.endDate ? "on_date" : "never";
}

export function RecurrenceSheet({
  visible,
  onClose,
  value,
  onChange,
  startKey,
  zone,
}: {
  visible: boolean;
  onClose: () => void;
  value: SerializedRecurrence | undefined;
  onChange: (next: SerializedRecurrence | undefined) => void;
  /** Day of the event, which a rule starts from until someone picks other days. */
  startKey: string;
  /** The clock of the event, which the server repeats it by. */
  zone: string;
}) {
  const pattern = value?.pattern ?? "NONE";
  // "On a date" without a date yet looks like "never" in the rule, so the choice is kept here and
  // read again each time the sheet opens.
  const [ends, setEnds] = useState<EndCondition>("never");
  const [wasVisible, setWasVisible] = useState(visible);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible) setEnds(endConditionOf(value));
  }

  const patch = (partial: Partial<SerializedRecurrence>) => {
    if (value) onChange({ ...value, ...partial });
  };

  const pickPattern = (next: string) => {
    if (next === "NONE") {
      onChange(undefined);
      setEnds("never");
      return;
    }
    onChange({
      ...ruleWithPattern(value, next, startKey),
      endDate: ends === "on_date" ? value?.endDate : undefined,
      maxOccurrences: ends === "after" ? value?.maxOccurrences : undefined,
    });
  };

  const toggleDay = (day: string) => {
    const days = value?.daysOfWeek ?? [];
    patch({ daysOfWeek: days.includes(day) ? days.filter((d) => d !== day) : [...days, day] });
  };

  const pickEnds = (next: EndCondition) => {
    setEnds(next);
    patch({
      maxOccurrences: next === "after" ? (value?.maxOccurrences ?? DEFAULT_TIMES) : undefined,
      endDate: next === "on_date" ? value?.endDate : undefined,
    });
  };

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader
        title="Repeat"
        subtitle={recurrenceLabel(value, zone) || "Does not repeat"}
        actions={[{ label: "Done", onPress: onClose }]}
      />
      <SheetScroll contentContainerStyle={styles.content}>
        <SheetSection title="How often">
          {PATTERNS.map((option) => (
            <SheetChip
              key={option.value}
              label={option.label}
              selected={pattern === option.value}
              onPress={() => pickPattern(option.value)}
            />
          ))}
        </SheetSection>

        {value && ["DAILY", "WEEKLY", "BIWEEKLY"].includes(pattern) ? (
          <SheetSection title="On">
            {DAYS.map((day) => (
              <SheetChip
                key={day.value}
                label={day.label}
                selected={value.daysOfWeek.includes(day.value)}
                onPress={() => toggleDay(day.value)}
                style={styles.day}
              />
            ))}
          </SheetSection>
        ) : null}

        {value && UNIT[pattern] ? (
          <View style={styles.numbers}>
            <NumberField
              style={styles.number}
              label="Every"
              unit={counted(UNIT[pattern], value.interval)}
              value={value.interval}
              max={99}
              onChange={(interval) => patch({ interval })}
            />
            {pattern === "MONTHLY" ? (
              <NumberField
                style={styles.number}
                label="On day"
                unit="of the month"
                value={value.dayOfMonth ?? dayOfMonth(startKey)}
                max={31}
                onChange={(dayOfMonth) => patch({ dayOfMonth })}
              />
            ) : null}
          </View>
        ) : null}

        {value ? (
          <SheetSection title="Ends">
            {ENDS.map((option) => (
              <SheetChip
                key={option.value}
                label={option.label}
                selected={ends === option.value}
                onPress={() => pickEnds(option.value)}
              />
            ))}
          </SheetSection>
        ) : null}
        {value && ends === "after" ? (
          <View style={styles.numbers}>
            <NumberField
              style={styles.number}
              label="Ends after"
              unit={counted("time", value.maxOccurrences ?? DEFAULT_TIMES)}
              value={value.maxOccurrences ?? DEFAULT_TIMES}
              max={999}
              onChange={(maxOccurrences) => patch({ maxOccurrences })}
            />
          </View>
        ) : null}
        {value && ends === "on_date" ? (
          <ListGroup style={styles.date}>
            <DateRow
              title="Last day"
              required
              value={value.endDate ? zonedDayKey(value.endDate, zone) : null}
              onChange={(dayKey) =>
                patch({ endDate: dayKey ? endDateOn(dayKey, zone) : undefined })
              }
            />
          </ListGroup>
        ) : null}
      </SheetScroll>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  content: { paddingTop: SPACE.xs, paddingBottom: SPACE.sm },
  // A week stays on one line.
  day: { flex: 1, paddingHorizontal: 0 },
  numbers: {
    flexDirection: "row",
    gap: SPACE.md,
    paddingHorizontal: GUTTER,
    paddingBottom: SPACE.xl,
  },
  number: { flex: 1 },
  date: { marginBottom: SPACE.md },
});
