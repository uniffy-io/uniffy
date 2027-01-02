import React, { useState } from "react";
import { clockLabel } from "@features/calendar/calendarLayout";
import { DatePickerSheet } from "@features/calendar/components/DatePickerSheet";
import { TimePickerSheet, minutesOf } from "@features/calendar/components/TimePickerSheet";
import { Chip } from "@shared/components/Chip";
import { ListRow } from "@shared/components/ListRow";
import { formatDateShort, parseCalendarDate } from "@shared/lib/dateFormatting";

/** One end of an event: its day, and its time unless the event is all-day. */
export function DateTimeRow({
  title,
  dayKey,
  time,
  earliest,
  onDay,
  onTime,
}: {
  title: string;
  /** "YYYY-MM-DD" */
  dayKey: string;
  /** "HH:MM" of a 24 hour clock */
  time?: string;
  earliest?: string;
  onDay: (dayKey: string) => void;
  onTime: (time: string) => void;
}) {
  const [open, setOpen] = useState<"day" | "time" | null>(null);
  const close = () => setOpen(null);
  const weekday = parseCalendarDate(dayKey).toLocaleDateString(undefined, { weekday: "short" });
  const day = `${weekday}, ${formatDateShort(dayKey)}`;
  const clock = time === undefined ? null : clockLabel(minutesOf(time));
  return (
    <>
      <ListRow
        title={title}
        trailing={
          <>
            <Chip
              label={day}
              onPress={() => setOpen("day")}
              accessibilityLabel={`${title} on ${day}`}
              accessibilityHint="Picks a date"
            />
            {clock ? (
              <Chip
                label={clock}
                onPress={() => setOpen("time")}
                accessibilityLabel={`${title} at ${clock}`}
                accessibilityHint="Picks a time"
              />
            ) : null}
          </>
        }
      />
      <DatePickerSheet
        visible={open === "day"}
        onClose={close}
        value={dayKey}
        earliest={earliest}
        onPick={onDay}
      />
      {time === undefined ? null : (
        <TimePickerSheet visible={open === "time"} onClose={close} value={time} onPick={onTime} />
      )}
    </>
  );
}
