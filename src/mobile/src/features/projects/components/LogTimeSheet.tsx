import React, { useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { Clock, X } from "phosphor-react-native";
import { BottomSheet } from "@shared/components/BottomSheet";
import { ListGroup } from "@shared/components/ListGroup";
import { ListRow } from "@shared/components/ListRow";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetScroll } from "@shared/components/SheetScroll";
import { TextField } from "@shared/components/TextField";
import { instantFromZonedWall, localDayKey, zonedParts } from "@shared/lib/zonedTime";
import { GUTTER, SPACE } from "@theme/tokens";
import { DateRow } from "@features/calendar/components/DateRow";
import { TimeRow } from "@features/calendar/components/TimeRow";
import { endOf, entryProblem, minutesOfDay, wallOf } from "@features/projects/timeClock";
import { formatMinutes, parseTimeInput } from "@features/projects/timeFormatting";

export interface LogTimeEntry {
  workDate: string;
  durationMinutes: number;
  description: string;
  /** ISO instant the work began; null keeps the entry off the clock. */
  startedAt: string | null;
}

const DEFAULT_START = "09:00";
const DEFAULT_MINUTES = 60;
// The keyboard lifts the sheet over a few frames; scrolling before it settles lands short.
const KEYBOARD_SETTLE_MS = 250;

function wallOfInstant(iso: string): string {
  const parts = zonedParts(new Date(iso));
  return wallOf(parts.hour * 60 + parts.minute);
}

export function LogTimeSheet({
  visible,
  onClose,
  taskTitle,
  onSave,
  saving = false,
  initial,
  defaultDay,
  title,
}: {
  visible: boolean;
  onClose: () => void;
  taskTitle: string;
  onSave: (entry: LogTimeEntry) => void;
  saving?: boolean;
  /** The entry being edited; absent when logging a new one. */
  initial?: LogTimeEntry;
  /** The day a new entry starts on; today when absent. */
  defaultDay?: string;
  title?: string;
}) {
  const scroll = useRef<ScrollView>(null);
  const [workDate, setWorkDate] = useState(localDayKey(new Date()));
  const [value, setValue] = useState("");
  const [note, setNote] = useState("");
  const [start, setStart] = useState<string | null>(null);

  // Seeded on the way in and not touched again until the sheet closes, so a
  // background refetch never discards what the person is typing.
  const [open, setOpen] = useState(false);
  if (visible && !open) {
    setOpen(true);
    setWorkDate(initial?.workDate ?? defaultDay ?? localDayKey(new Date()));
    setValue(initial ? formatMinutes(initial.durationMinutes) : "");
    setNote(initial?.description ?? "");
    setStart(initial?.startedAt ? wallOfInstant(initial.startedAt) : null);
  }
  if (!visible && open) setOpen(false);

  const trimmed = value.trim();
  const parsed = trimmed ? parseTimeInput(trimmed) : null;
  const invalid = trimmed.length > 0 && parsed === null;
  const problem = entryProblem(parsed, start);
  const canSave = parsed !== null && parsed > 0 && problem === null && !saving;
  const end = start ? endOf(start, parsed ?? 0) : null;

  const save = () => {
    if (!canSave || parsed === null) return;
    onSave({
      workDate,
      durationMinutes: parsed,
      description: note.trim(),
      startedAt: start ? instantFromZonedWall(workDate, start).toISOString() : null,
    });
  };

  const addTimes = () => {
    setStart(DEFAULT_START);
    if (parsed === null) setValue(formatMinutes(DEFAULT_MINUTES));
  };

  // An end sets the length; one at or before the start is not a range.
  const pickEnd = (wall: string) => {
    if (!start) return;
    const minutes = minutesOfDay(wall) - minutesOfDay(start);
    if (minutes > 0) setValue(formatMinutes(minutes));
  };

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader
        title={title ?? "Log time"}
        subtitle={taskTitle}
        busy={saving}
        actions={[{ label: initial ? "Save" : "Log", onPress: save, disabled: !canSave }]}
      />

      <SheetScroll
        ref={scroll}
        style={styles.scroll}
        contentContainerStyle={styles.body}

        showsVerticalScrollIndicator={false}
      >
        <TextField
          label="Duration"
          value={value}
          onChangeText={setValue}
          placeholder="2h 30m"
          autoFocus
          autoCorrect={false}
          returnKeyType="done"
          onSubmitEditing={save}
          error={
            invalid ? "Use a format like 2h, 30m, 2h 30m, or a plain number of minutes." : problem
          }
          help={
            parsed !== null
              ? `Logs ${formatMinutes(parsed)}`
              : "How long you worked on this task that day."
          }
          style={styles.field}
          testID="log-time-duration"
        />

        <ListGroup>
          <DateRow required title="Day" value={workDate} onChange={setWorkDate} />
          {start && end ? (
            <>
              <View testID="log-time-clock">
                <TimeRow title="Starts" value={start} onChange={setStart} />
                <TimeRow title="Ends" value={end} onChange={pickEnd} />
              </View>
              <ListRow
                icon={X}
                title="Remove start and end"
                muted
                onPress={() => setStart(null)}
                testID="log-time-clear-clock"
              />
            </>
          ) : (
            <ListRow
              icon={Clock}
              title="Add start and end time"
              onPress={addTimes}
              testID="log-time-add-clock"
            />
          )}
        </ListGroup>

        <TextField
          label="Note (optional)"
          value={note}
          onChangeText={setNote}
          onFocus={() =>
            setTimeout(() => scroll.current?.scrollToEnd({ animated: true }), KEYBOARD_SETTLE_MS)
          }
          placeholder="What did you work on?"
          multiline
          style={styles.field}
          testID="log-time-note"
        />
      </SheetScroll>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  // Shrinks with the sheet's keyboard-lowered cap so the fields scroll instead of clipping.
  scroll: { flexShrink: 1 },
  body: { gap: SPACE.xl, paddingTop: SPACE.xs, paddingBottom: SPACE.lg },
  field: { paddingHorizontal: GUTTER },
});
