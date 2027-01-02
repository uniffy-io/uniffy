import React, { useState } from "react";
import { StyleSheet, View } from "react-native";
import { BottomSheet } from "@shared/components/BottomSheet";
import { SheetHeader } from "@shared/components/SheetHeader";
import { TextField } from "@shared/components/TextField";
import { GUTTER, SPACE } from "@theme/tokens";
import { formatMinutes, parseTimeInput } from "@features/projects/timeFormatting";

export function TimeInputSheet({
  visible,
  onClose,
  title,
  minutes,
  onSave,
}: {
  visible: boolean;
  onClose: () => void;
  title: string;
  minutes: number | undefined;
  onSave: (minutes: number | null) => void;
}) {
  const [value, setValue] = useState("");

  // Seeded on the way in and not touched again until the sheet closes: keying
  // the reseed off `minutes` would let a background refetch of the task discard
  // what the user is typing.
  const [open, setOpen] = useState(false);
  if (visible && !open) {
    setOpen(true);
    setValue(minutes ? formatMinutes(minutes) : "");
  }
  if (!visible && open) setOpen(false);

  const trimmed = value.trim();
  const parsed = trimmed ? parseTimeInput(trimmed) : null;
  const invalid = trimmed.length > 0 && parsed === null;

  const save = () => {
    if (invalid) return;
    onSave(trimmed ? parsed : null);
  };

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader title={title} actions={[{ label: "Save", onPress: save, disabled: invalid }]} />

      <View style={styles.body}>
        <TextField
          value={value}
          onChangeText={setValue}
          placeholder="2h 30m"
          accessibilityLabel={title}
          autoFocus
          autoCorrect={false}
          returnKeyType="done"
          onSubmitEditing={save}
          error={
            invalid ? "Use a format like 2h, 30m, 2h 30m, or a plain number of minutes." : undefined
          }
          help={parsed !== null ? `Saves as ${formatMinutes(parsed)}` : "Leave empty to clear."}
        />
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: GUTTER, paddingTop: SPACE.xs, paddingBottom: SPACE.lg },
});
