import React, { useState } from "react";
import { DatePickerSheet } from "@features/calendar/components/DatePickerSheet";
import { ListRow } from "@shared/components/ListRow";
import { formatDateShort } from "@shared/lib/dateFormatting";

type DateRowProps = {
  title: string;
  /** "YYYY-MM-DD" */
  value: string | null;
  /** "YYYY-MM-DD". Days before it cannot be picked. */
  earliest?: string;
  /** The date can go away again, which reports null. */
  onChange: (date: string | null) => void;
} & { required?: false };

type RequiredDateRowProps = Omit<DateRowProps, "onChange" | "required"> & {
  required: true;
  onChange: (date: string) => void;
};

/** A day in a group of fields. It opens a month to pick another one. */
export function DateRow(props: DateRowProps | RequiredDateRowProps) {
  const { title, value, earliest, onChange } = props;
  const [open, setOpen] = useState(false);
  return (
    <>
      <ListRow
        title={title}
        value={value ? formatDateShort(value) : "Add"}
        chevron
        onPress={() => setOpen(true)}
        accessibilityHint="Picks a date"
      />
      <DatePickerSheet
        visible={open}
        onClose={() => setOpen(false)}
        value={value}
        earliest={earliest}
        onPick={onChange}
        onClear={props.required ? undefined : () => props.onChange(null)}
      />
    </>
  );
}
