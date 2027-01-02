import React from "react";
import { StyleSheet, View } from "react-native";
import { DateTimeRow } from "@features/calendar/components/DateTimeRow";
import { minutesBetween, timeInput } from "@features/calendar/eventTimes";
import type { EventForm } from "@features/calendar/useEventForm";
import { Chip } from "@shared/components/Chip";
import { ListGroup } from "@shared/components/ListGroup";
import { ToggleRow } from "@shared/components/ToggleRow";
import { GUTTER, SPACE } from "@theme/tokens";

const DURATIONS = [
  { minutes: 30, label: "30m" },
  { minutes: 60, label: "1h" },
  { minutes: 90, label: "1.5h" },
  { minutes: 120, label: "2h" },
];

export function EventTimeGroup({ form }: { form: EventForm }) {
  const { fields, patch, days } = form;
  const { start, end, isAllDay } = fields;
  const length = minutesBetween(fields);
  return (
    <ListGroup>
      <ToggleRow
        label="All day"
        value={isAllDay}
        onValueChange={(next) => patch({ isAllDay: next })}
      />
      <DateTimeRow
        title="Starts"
        dayKey={days.startKey}
        time={isAllDay ? undefined : timeInput(start)}
        onDay={form.setStartDate}
        onTime={form.setStartTime}
      />
      <DateTimeRow
        title="Ends"
        dayKey={days.endKey}
        time={isAllDay ? undefined : timeInput(end)}
        earliest={days.startKey}
        onDay={form.setEndDate}
        onTime={form.setEndTime}
      />
      {isAllDay ? null : (
        <View style={styles.durations} accessibilityLabel="Length">
          {DURATIONS.map(({ minutes, label }) => (
            <Chip
              key={minutes}
              label={label}
              selected={minutes === length}
              onPress={() => form.setDuration(minutes)}
            />
          ))}
        </View>
      )}
    </ListGroup>
  );
}

const styles = StyleSheet.create({
  durations: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: SPACE.sm,
    paddingHorizontal: GUTTER,
    paddingVertical: SPACE.md,
  },
});
