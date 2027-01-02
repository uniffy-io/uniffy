import React, { useState } from "react";
import { StyleSheet, View } from "react-native";
import { BottomSheet } from "@shared/components/BottomSheet";
import { ColorSwatches } from "@shared/components/ColorSwatches";
import { SheetHeader } from "@shared/components/SheetHeader";
import { TextField } from "@shared/components/TextField";
import { tellIfOffline } from "@shared/lib/alertFailure";
import { STATUS_PALETTE } from "@theme/theme";
import { GUTTER, SPACE } from "@theme/tokens";

const COLORS = STATUS_PALETTE.map((value, index) => ({ value, name: `Color ${index + 1}` }));

/** Creates a status when `initialLabel` is empty, edits one otherwise. */
export function StatusEditorSheet({
  visible,
  onClose,
  title,
  initialLabel,
  initialColor,
  onSave,
}: {
  visible: boolean;
  onClose: () => void;
  title: string;
  initialLabel: string;
  initialColor: string;
  onSave: (label: string, color: string) => void;
}) {
  const [label, setLabel] = useState(initialLabel);
  const [color, setColor] = useState(initialColor);

  // Seeded on the way in and not touched again until the sheet closes, so an
  // edit starts from the row it was opened on and nothing later overwrites it.
  const [open, setOpen] = useState(false);
  if (visible && !open) {
    setOpen(true);
    setLabel(initialLabel);
    setColor(initialColor);
  }
  if (!visible && open) setOpen(false);

  const trimmed = label.trim();

  const save = () => {
    if (!trimmed || tellIfOffline("Could not save")) return;
    onSave(trimmed, color);
    onClose();
  };

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader
        title={title}
        actions={[{ label: initialLabel ? "Save" : "Create", onPress: save, disabled: !trimmed }]}
      />

      <View style={styles.body}>
        <TextField
          label="Name"
          value={label}
          onChangeText={setLabel}
          placeholder="In review"
          autoFocus
          returnKeyType="done"
          onSubmitEditing={save}
        />
        <ColorSwatches colors={COLORS} current={initialColor} value={color} onChange={setColor} />
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: SPACE.lg, paddingHorizontal: GUTTER, paddingTop: SPACE.xs, paddingBottom: SPACE.sm },
});
