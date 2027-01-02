import React, { useEffect, useRef, useState } from "react";
import { StyleSheet, TextInput } from "react-native";
import { BottomSheet } from "@shared/components/BottomSheet";
import { SheetHeader } from "@shared/components/SheetHeader";
import { useTheme } from "@shared/hooks/useTheme";
import { focusField } from "@shared/lib/focusField";
import { GUTTER, SPACE } from "@theme/tokens";
import { TYPE } from "@theme/typography";

export function FileDescriptionSheet({
  visible,
  description,
  onClose,
  onSave,
  saving,
}: {
  visible: boolean;
  description: string;
  onClose: () => void;
  onSave: (description: string) => void;
  saving: boolean;
}) {
  const T = useTheme();
  const inputRef = useRef<TextInput>(null);
  const [value, setValue] = useState(description);

  // Each opening starts from the saved text. An effect would paint the last draft for a frame.
  const [wasVisible, setWasVisible] = useState(visible);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible) setValue(description);
  }

  useEffect(() => {
    if (visible) focusField(inputRef);
  }, [visible]);

  return (
    <BottomSheet visible={visible} onClose={onClose} fill>
      <SheetHeader
        title="Description"
        busy={saving}
        actions={[{ label: "Save", onPress: () => onSave(value.trim()), disabled: saving }]}
      />
      <TextInput
        ref={inputRef}
        style={[styles.input, { color: T.text }]}
        value={value}
        onChangeText={setValue}
        placeholder="Describe this file"
        placeholderTextColor={T.textFaint}
        selectionColor={T.accent}
        cursorColor={T.accentText}
        accessibilityLabel="Description"
        multiline
        textAlignVertical="top"
      />
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  // `flex` rather than a height: the sheet is already sized to the space above
  // the keyboard, so the input takes whatever the header leaves.
  input: { ...TYPE.body, flex: 1, paddingHorizontal: GUTTER, paddingVertical: SPACE.sm },
});
