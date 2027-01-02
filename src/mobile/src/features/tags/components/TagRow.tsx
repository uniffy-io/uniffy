import React from "react";
import { StyleSheet, View } from "react-native";
import { Plus } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { StatusPill } from "@shared/components/StatusPill";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { GUTTER, SPACE } from "@theme/tokens";

/** Tags of one item. The whole row opens the picker. */
export function TagRow({
  tags,
  onPress,
}: {
  tags: { id: string; name: string; color: string }[];
  onPress: () => void;
}) {
  const T = useTheme();
  const names = tags.map((tag) => tag.name).join(", ");
  return (
    <Touch
      onPress={onPress}
      accessibilityLabel={names ? `Tags: ${names}` : "Add tag"}
      accessibilityHint="Changes the tags"
      style={styles.row}
    >
      {tags.map((tag) => (
        <StatusPill key={tag.id} label={tag.name} color={tag.color} />
      ))}
      <View style={styles.add}>
        <Plus size={16} color={T.textDim} />
        {tags.length === 0 ? (
          <AppText variant="subhead" tone="secondary">
            Add tag
          </AppText>
        ) : null}
      </View>
    </Touch>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: SPACE.sm,
    paddingHorizontal: GUTTER,
    paddingVertical: 10,
    marginVertical: -10,
  },
  add: { flexDirection: "row", alignItems: "center", gap: SPACE.xs, minHeight: 24 },
});
