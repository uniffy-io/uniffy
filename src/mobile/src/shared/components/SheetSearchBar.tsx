import React from "react";
import { View, TextInput, TouchableOpacity, StyleSheet } from "react-native";
import { X } from "phosphor-react-native";
import { useTheme } from "@shared/hooks/useTheme";
import { FONT } from "@theme/typography";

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
  const T = useTheme();

  return (
    <View style={[styles.bar, { backgroundColor: T.pageBg, borderColor: T.border }]}>
      <TextInput
        style={[styles.input, { color: T.textBright }]}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={T.textDim}
        accessibilityLabel={placeholder}
        autoCapitalize={autoCapitalize}
        autoCorrect={false}
        returnKeyType="done"
      />
      {value.length > 0 && (
        <TouchableOpacity
          onPress={() => onChangeText("")}
          style={styles.clear}
          accessibilityRole="button"
          accessibilityLabel="Clear search"
        >
          <X size={15} color={T.textDim} weight="bold" />
        </TouchableOpacity>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginHorizontal: 16,
    marginBottom: 8,
    paddingLeft: 12,
    minHeight: 44,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  input: { flex: 1, fontSize: 15, fontFamily: FONT.regular, paddingHorizontal: 0, minHeight: 44 },
  clear: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
});
