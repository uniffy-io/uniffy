import React from "react";
import { ListRow } from "@shared/components/ListRow";
import { zonedParts } from "@shared/lib/zonedTime";
import { DeleteButton } from "@features/projects/components/DeleteButton";
import type { TaskLabel } from "@features/projects/taskLabels";
import { endOf, wallOf } from "@features/projects/timeClock";
import { formatMinutes } from "@features/projects/timeFormatting";
import type { SerializedWorklog } from "@features/projects/timeSerializer";

function clockOf(entry: SerializedWorklog): string | null {
  if (!entry.startedAt) return null;
  const parts = zonedParts(new Date(entry.startedAt));
  const start = wallOf(parts.hour * 60 + parts.minute);
  return `${start} to ${endOf(start, entry.durationMinutes)}`;
}

/** Time on one task on one day. */
export function TimeEntryRow({
  entry,
  label,
  onPress,
  onDelete,
  testID,
}: {
  entry: SerializedWorklog;
  /** Missing for a task the person cannot open. */
  label: TaskLabel | undefined;
  onPress?: () => void;
  onDelete?: () => void;
  testID?: string;
}) {
  const title = label?.title ?? "Task";
  const minutes = formatMinutes(entry.durationMinutes);
  const facts = [label?.code, clockOf(entry), entry.description].filter(Boolean).join(", ");
  const deletion = onDelete && { label: "Delete entry", onPress: onDelete };
  return (
    <ListRow
      title={title}
      subtitle={facts || undefined}
      subtitleLines={2}
      meta={minutes}
      metaTone="primary"
      onPress={onPress}
      accessibilityLabel={`${onPress ? "Edit " : ""}${minutes} on ${title}`}
      spokenActions={deletion && [deletion]}
      trailing={deletion ? <DeleteButton {...deletion} testID="day-entry-delete" /> : undefined}
      testID={testID}
    />
  );
}
