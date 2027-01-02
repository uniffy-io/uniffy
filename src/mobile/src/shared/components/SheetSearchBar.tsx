import React from "react";
import { StyleSheet } from "react-native";
import { SearchField } from "@shared/components/SearchField";
import { GUTTER, SPACE } from "@theme/tokens";

/** Filter field for a `BottomSheet`, with the clear affordance every list needs. */
export function SheetSearchBar({
  value,
  onChangeText,
  placeholder,
  autoCapitalize = "sentences",
}: {
  value: string;
  onChangeText: (next: string) => void;
  placeholder: string;
  autoCapitalize?: "none" | "sentences";
}) {
  return (
    <SearchField
      value={value}
      onChangeText={onChangeText}
      placeholder={placeholder}
      autoCapitalize={autoCapitalize}
      style={styles.bar}
    />
  );
}

const styles = StyleSheet.create({
  bar: { marginHorizontal: GUTTER, marginBottom: SPACE.md },
});
