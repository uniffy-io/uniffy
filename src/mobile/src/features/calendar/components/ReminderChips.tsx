import React from "react";
import { StyleSheet, View } from "react-native";
import { Chip } from "@shared/components/Chip";
import { SPACE } from "@theme/tokens";

export const REMINDER_OPTIONS = [
  { value: 15, label: "15 min before" },
  { value: 30, label: "30 min before" },
  { value: 60, label: "1 hour before" },
  { value: 1440, label: "1 day before" },
] as const;

export function reminderLabel(minutes: number): string {
  const known = REMINDER_OPTIONS.find((option) => option.value === minutes);
  if (known) return known.label;
  if (minutes % 1440 === 0) return `${minutes / 1440} days before`;
  if (minutes % 60 === 0) return `${minutes / 60} hours before`;
  return `${minutes} min before`;
}

export function ReminderChips({
  value,
  onChange,
}: {
  value: number[];
  onChange: (reminders: number[]) => void;
}) {
  const toggle = (minutes: number) =>
    onChange(
      value.includes(minutes)
        ? value.filter((kept) => kept !== minutes)
        : [...value, minutes].sort((a, b) => a - b),
    );
  return (
    <View style={styles.row}>
      {REMINDER_OPTIONS.map((option) => (
        <Chip
          key={option.value}
          label={option.label}
          selected={value.includes(option.value)}
          onPress={() => toggle(option.value)}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm },
});
