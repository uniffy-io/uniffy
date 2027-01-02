import React from "react";
import { StyleSheet, View } from "react-native";
import type { EventStatusValue } from "@features/calendar/calendarSerializer";
import type { EventFields } from "@features/calendar/useEventForm";
import { ListGroup } from "@shared/components/ListGroup";
import { SegmentedControl } from "@shared/components/SegmentedControl";
import { ToggleRow } from "@shared/components/ToggleRow";
import { useTheme } from "@shared/hooks/useTheme";
import { SPACE } from "@theme/tokens";

const STATUS: { value: EventStatusValue; label: string }[] = [
  { value: "confirmed", label: "Confirmed" },
  { value: "tentative", label: "Tentative" },
  { value: "cancelled", label: "Cancelled" },
];

type EventStateOptionsProps = {
  value: Pick<
    EventFields,
    "status" | "visibility" | "transparency" | "isOutOfOffice" | "isFocusTime"
  >;
  onChange: (next: Partial<EventStateOptionsProps["value"]>) => void;
};

/** An event that takes place, can be seen and blocks its time, as most do. */
export function isPlainEvent(value: EventStateOptionsProps["value"]): boolean {
  return (
    value.status === "confirmed" &&
    value.visibility !== "private" &&
    value.transparency !== "transparent" &&
    !value.isOutOfOffice &&
    !value.isFocusTime
  );
}

/** What an event says to others: whether it happens, who sees it and if it blocks time. */
export function EventStateOptions({ value, onChange }: EventStateOptionsProps) {
  const T = useTheme();
  return (
    <ListGroup
      title="Status"
      footer={
        value.status === "cancelled"
          ? "Attendees still see a cancelled event. It blocks no time."
          : undefined
      }
    >
      <View style={[styles.status, { borderBottomColor: T.border }]}>
        <SegmentedControl
          items={STATUS}
          value={value.status}
          onChange={(status) => onChange({ status })}
          accessibilityLabel="Status"
        />
      </View>
      <ToggleRow
        label="Private"
        sub="Others only see that you are busy"
        value={value.visibility === "private"}
        onValueChange={(on) => onChange({ visibility: on ? "private" : "standard" })}
      />
      <ToggleRow
        label="Free"
        sub="Does not block your time"
        value={value.transparency === "transparent"}
        onValueChange={(on) => onChange({ transparency: on ? "transparent" : "opaque" })}
      />
      <ToggleRow
        label="Out of office"
        sub="Tells others that you are away"
        value={value.isOutOfOffice}
        onValueChange={(isOutOfOffice) => onChange({ isOutOfOffice })}
      />
      <ToggleRow
        label="Focus time"
        sub="Time to work without meetings"
        value={value.isFocusTime}
        onValueChange={(isFocusTime) => onChange({ isFocusTime })}
      />
    </ListGroup>
  );
}

const styles = StyleSheet.create({
  status: { padding: SPACE.md, borderBottomWidth: StyleSheet.hairlineWidth },
});
