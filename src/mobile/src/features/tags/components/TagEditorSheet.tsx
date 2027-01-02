import React, { useState } from "react";
import { Alert, StyleSheet, View } from "react-native";
import { BottomSheet } from "@shared/components/BottomSheet";
import { Button } from "@shared/components/Button";
import { ColorSwatches } from "@shared/components/ColorSwatches";
import { SheetHeader } from "@shared/components/SheetHeader";
import { TextField } from "@shared/components/TextField";
import { userFacingError } from "@shared/lib/userFacingError";
import { TAG_COLORS, isTagName } from "@features/tags/tagSerializer";
import type { SerializedTag } from "@features/tags/tagSerializer";
import { useTagMutations } from "@features/tags/useTags";
import { GUTTER, SPACE } from "@theme/tokens";

export function TagEditorSheet({
  visible,
  tag,
  onClose,
}: {
  visible: boolean;
  /** Null creates a tag. */
  tag: SerializedTag | null;
  onClose: () => void;
}) {
  const { create, update } = useTagMutations();
  const [name, setName] = useState("");
  const [color, setColor] = useState<string>(TAG_COLORS[0].value);
  const [description, setDescription] = useState("");
  const busy = create.isPending || update.isPending;

  // Each opening starts from its tag. An effect would paint the last one for a frame.
  const [wasVisible, setWasVisible] = useState(false);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible) {
      setName(tag?.name ?? "");
      setColor(tag?.color ?? TAG_COLORS[0].value);
      setDescription(tag?.description ?? "");
    }
  }

  const trimmed = name.trim();
  const valid = isTagName(trimmed);

  const submit = async () => {
    if (!valid || busy) return;
    try {
      if (tag) await update.mutateAsync({ tagId: tag.id, name: trimmed, color, description });
      else await create.mutateAsync({ name: trimmed, color, description });
      onClose();
    } catch (error) {
      Alert.alert("Could not save tag", userFacingError(error, "The tag was not saved."));
    }
  };

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader title={tag ? "Edit tag" : "New tag"} />
      <View style={styles.body}>
        <TextField
          label="Name"
          value={name}
          onChangeText={setName}
          error={trimmed && !valid ? "Use at least one Latin letter or a digit." : undefined}
          autoCapitalize="none"
          autoFocus={!tag}
          returnKeyType="next"
        />
        <TextField
          label="Description"
          placeholder="Optional"
          value={description}
          onChangeText={setDescription}
          returnKeyType="done"
          onSubmitEditing={() => void submit()}
        />
        <ColorSwatches colors={TAG_COLORS} current={tag?.color} value={color} onChange={setColor} />
        <Button
          full
          label={tag ? "Save" : "Create"}
          onPress={() => void submit()}
          disabled={!valid}
          busy={busy}
        />
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: GUTTER, paddingBottom: SPACE.sm, gap: SPACE.lg },
});
