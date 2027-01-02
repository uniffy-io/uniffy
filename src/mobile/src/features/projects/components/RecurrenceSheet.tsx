import React, { useState } from "react";
import { StyleSheet, View } from "react-native";
import { BottomSheet } from "@shared/components/BottomSheet";
import { NumberField } from "@shared/components/NumberField";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetScroll } from "@shared/components/SheetScroll";
import { SheetSection, SheetChip } from "@shared/components/SheetSection";
import { tellIfOffline } from "@shared/lib/alertFailure";
import { GUTTER, SPACE } from "@theme/tokens";
import {
  RECURRENCE_PATTERNS,
  DAYS_OF_WEEK,
  describeRecurrence,
  defaultRecurrence,
  parseRecurrence,
  serializeRecurrence,
} from "@features/projects/taskRecurrence";
import type { RecurrenceConfig, RecurrencePattern } from "@features/projects/taskRecurrence";

const UNIT: Record<Exclude<RecurrencePattern, "biweekly">, string> = {
  daily: "days",
  weekly: "weeks",
  monthly: "months",
  yearly: "years",
};

export function RecurrenceSheet({
  visible,
  onClose,
  rule,
  onSave,
}: {
  visible: boolean;
  onClose: () => void;
  rule: string | undefined;
  onSave: (rule: string | null) => void;
}) {
  const [config, setConfig] = useState<RecurrenceConfig>(
    () => parseRecurrence(rule) ?? defaultRecurrence(),
  );

  // Seeded on the way in and not touched again until the sheet closes: keying
  // the reseed off `rule` would let a background refetch of the task discard
  // whatever the user is part-way through choosing.
  const [open, setOpen] = useState(false);
  if (visible && !open) {
    setOpen(true);
    setConfig(parseRecurrence(rule) ?? defaultRecurrence());
  }
  if (!visible && open) setOpen(false);

  const weekly = config.pattern === "weekly" || config.pattern === "biweekly";

  const save = (next: string | null) => {
    if (tellIfOffline("Could not save")) return;
    onSave(next);
    onClose();
  };

  const toggleDay = (day: string) => {
    const current = config.days_of_week ?? [];
    const next = current.includes(day) ? current.filter((d) => d !== day) : [...current, day];
    setConfig({ ...config, days_of_week: next.length > 0 ? next : undefined });
  };

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader
        title="Repeat"
        subtitle={describeRecurrence(config)}
        actions={[
          ...(rule ? [{ label: "Remove", tone: "muted" as const, onPress: () => save(null) }] : []),
          { label: "Save", onPress: () => save(serializeRecurrence(config)) },
        ]}
      />

      <SheetScroll contentContainerStyle={styles.content}>
        <SheetSection title="How often">
          {RECURRENCE_PATTERNS.map((option) => (
            <SheetChip
              key={option.value}
              label={option.label}
              selected={config.pattern === option.value}
              onPress={() => setConfig({ ...config, pattern: option.value as RecurrencePattern })}
            />
          ))}
        </SheetSection>

        {weekly ? (
          <SheetSection title="On">
            {DAYS_OF_WEEK.map((day) => (
              <SheetChip
                key={day.value}
                label={day.short}
                selected={(config.days_of_week ?? []).includes(day.value)}
                onPress={() => toggleDay(day.value)}
              />
            ))}
          </SheetSection>
        ) : null}

        <View style={styles.numbers}>
          {config.pattern === "biweekly" ? null : (
            <NumberField
              label="Every"
              unit={UNIT[config.pattern]}
              value={config.interval}
              max={99}
              onChange={(interval) => setConfig({ ...config, interval })}
              style={styles.number}
            />
          )}
          <NumberField
            label="Ends after"
            unit="times"
            value={config.max_occurrences ?? null}
            max={999}
            placeholder="Never"
            onChange={(times) => setConfig({ ...config, max_occurrences: times })}
            onClear={() => setConfig({ ...config, max_occurrences: null })}
            style={styles.number}
          />
        </View>
      </SheetScroll>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  content: { paddingTop: SPACE.xs, paddingBottom: SPACE.sm },
  numbers: { flexDirection: "row", gap: SPACE.md, paddingHorizontal: GUTTER },
  number: { flex: 1 },
});
