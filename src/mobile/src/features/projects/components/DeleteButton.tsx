import React from "react";
import { StyleSheet } from "react-native";
import { Trash } from "phosphor-react-native";
import { IconButton } from "@shared/components/IconButton";
import { SPACE } from "@theme/tokens";

/** At the end of a row. Its target reaches to the edge of the row and does not make it taller. */
export function DeleteButton({
  label,
  onPress,
  testID,
}: {
  label: string;
  onPress: () => void;
  testID?: string;
}) {
  return (
    <IconButton
      icon={Trash}
      iconSize={20}
      tone="secondary"
      label={label}
      onPress={onPress}
      testID={testID}
      style={styles.button}
    />
  );
}

const styles = StyleSheet.create({
  button: { marginRight: -SPACE.md, marginVertical: -SPACE.sm },
});
