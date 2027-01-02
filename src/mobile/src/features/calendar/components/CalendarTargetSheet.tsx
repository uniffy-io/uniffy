import React from "react";
import { calendarHint } from "@features/calendar/calendarList";
import type { SerializedCalendar } from "@features/calendar/calendarSerializer";
import { ChoiceSheet } from "@shared/components/ChoiceSheet";
import { ColorDot } from "@shared/components/ColorDot";

/** Picks the calendar an event is filed on. Callers pass only calendars the member can edit. */
export function CalendarTargetSheet({
  visible,
  onClose,
  calendars,
  selectedId,
  onSelect,
}: {
  visible: boolean;
  onClose: () => void;
  calendars: SerializedCalendar[];
  selectedId: string;
  onSelect: (calendarId: string) => void;
}) {
  return (
    <ChoiceSheet
      visible={visible}
      onClose={onClose}
      title="Calendar"
      choices={calendars.map((calendar) => ({
        value: calendar.id,
        label: calendar.label,
        subtitle: calendarHint(calendar),
        leading: <ColorDot color={calendar.color} />,
      }))}
      value={selectedId}
      onSelect={onSelect}
    />
  );
}
