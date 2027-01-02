import React, { useState } from "react";
import { clockLabel } from "@features/calendar/calendarLayout";
import { TimePickerSheet, minutesOf } from "@features/calendar/components/TimePickerSheet";
import { ListRow } from "@shared/components/ListRow";

type TimeRowProps = {
  title: string;
  /** "HH:MM" of a 24 hour clock */
  value: string;
  onChange: (value: string) => void;
};

/** A time in a group of fields. It opens a wheel. */
export function TimeRow({ title, value, onChange }: TimeRowProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <ListRow
        title={title}
        value={clockLabel(minutesOf(value))}
        chevron
        onPress={() => setOpen(true)}
        accessibilityHint="Picks a time"
      />
      <TimePickerSheet
        visible={open}
        onClose={() => setOpen(false)}
        value={value}
        onPick={onChange}
      />
    </>
  );
}
