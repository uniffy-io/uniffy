import React, { useState } from "react";
import { StyleSheet, View } from "react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { BottomSheet } from "@shared/components/BottomSheet";
import { Button } from "@shared/components/Button";
import { SheetHeader } from "@shared/components/SheetHeader";
import { TextField } from "@shared/components/TextField";
import { GUTTER, SPACE } from "@theme/tokens";

/**
 * Asks for a single name - a new folder, a category, a rename. A sheet rather
 * than a centred dialog because it is the only shape that stays whole once the
 * keyboard is up: `BottomSheet` lifts and shrinks by the keyboard inset, where
 * a centred card is simply covered from the input down, hiding its own buttons.
 */
export function NamePromptSheet({
  visible,
  title,
  cta,
  onClose,
  onSubmit,
  initialName,
  lockedSuffix = "",
  placeholder = "Name",
  pending = false,
  icon,
}: {
  visible: boolean;
  title: string;
  cta: string;
  onClose: () => void;
  onSubmit: (name: string) => void;
  initialName?: string;
  /** Read-only tail kept out of the editable text, e.g. a file's extension. */
  lockedSuffix?: string;
  placeholder?: string;
  pending?: boolean;
  icon?: PhosphorIcon;
}) {
  const fullInitial = initialName ?? "";
  const suffix = lockedSuffix && fullInitial.endsWith(lockedSuffix) ? lockedSuffix : "";
  const editableInitial = fullInitial.slice(0, fullInitial.length - suffix.length);
  const [name, setName] = useState(editableInitial);

  // Render-phase reset, so reopening for a different subject never shows the
  // previous one's name. An effect would paint the stale value for a frame.
  const [wasVisible, setWasVisible] = useState(visible);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible) setName(editableInitial);
  }

  const trimmed = name.trim();
  const submit = () => {
    if (!trimmed || pending) return;
    onSubmit(trimmed + suffix);
  };

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader title={title} />
      <View style={styles.body}>
        <TextField
          value={name}
          onChangeText={setName}
          placeholder={placeholder}
          leading={icon}
          trailing={suffix ? <AppText tone="secondary">{suffix}</AppText> : undefined}
          autoFocus
          returnKeyType="done"
          onSubmitEditing={submit}
        />
        <Button label={cta} onPress={submit} disabled={!trimmed} busy={pending} full />
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: GUTTER, paddingBottom: SPACE.sm, gap: SPACE.lg },
});
