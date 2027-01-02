import React from "react";
import { StyleSheet, View } from "react-native";
import { SegmentedControl } from "@shared/components/SegmentedControl";
import { GUTTER, SPACE } from "@theme/tokens";

export type NoteSpace = "personal" | "organization";

const SPACES: { value: NoteSpace; label: string }[] = [
  { value: "personal", label: "Personal" },
  { value: "organization", label: "Organization" },
];

/** Who a note is for, shared by the create and move sheets. */
export function SpacePicker({
  value,
  onSelect,
}: {
  value: NoteSpace;
  onSelect: (space: NoteSpace) => void;
}) {
  return (
    <View style={styles.wrap}>
      <SegmentedControl
        items={SPACES}
        value={value}
        onChange={onSelect}
        accessibilityLabel="Space"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: GUTTER, paddingBottom: SPACE.md },
});
