import React from "react";
import { ArrowsClockwise, CalendarBlank, FastForward } from "phosphor-react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { RecurrenceEditScope } from "@uniffy/proto/cal/v1/calendar_pb";
import { BottomSheet } from "@shared/components/BottomSheet";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetRow } from "@shared/components/SheetRow";

type ScopeOption = {
  value: RecurrenceEditScope;
  icon: PhosphorIcon;
  label: string;
  edit: string;
  delete: string;
};

// The web asks the same with the same words, in RecurrenceEditScopeDialog.
const OPTIONS: ScopeOption[] = [
  {
    value: RecurrenceEditScope.THIS_EVENT,
    icon: CalendarBlank,
    label: "This event",
    edit: "Only modify this occurrence",
    delete: "Only cancel this occurrence",
  },
  {
    value: RecurrenceEditScope.ALL_EVENTS,
    icon: ArrowsClockwise,
    label: "All events",
    edit: "Modify the entire series",
    delete: "Delete the entire series",
  },
  {
    value: RecurrenceEditScope.THIS_AND_FOLLOWING,
    icon: FastForward,
    label: "This and following events",
    edit: "Modify from this occurrence onwards",
    delete: "Cancel from this occurrence onwards",
  },
];

/** Asks how far a change of a recurring event reaches. A choice acts at once. */
export function RecurrenceScopeSheet({
  visible,
  onClose,
  onSelect,
  action,
  busy,
}: {
  visible: boolean;
  onClose: () => void;
  onSelect: (scope: RecurrenceEditScope) => void;
  action: "edit" | "delete";
  busy?: boolean;
}) {
  const isDelete = action === "delete";

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader
        title={isDelete ? "Delete recurring event" : "Edit recurring event"}
        busy={busy}
      />

      {OPTIONS.map((option) => (
        <SheetRow
          key={option.value}
          title={option.label}
          subtitle={isDelete ? option.delete : option.edit}
          icon={option.icon}
          destructive={isDelete}
          onPress={() => onSelect(option.value)}
        />
      ))}
    </BottomSheet>
  );
}
