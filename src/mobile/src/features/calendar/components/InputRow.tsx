import React from "react";
import { StyleSheet, TextInput, View } from "react-native";
import type { TextInputProps } from "react-native";
import { AppText } from "@shared/components/AppText";
import { useTheme } from "@shared/hooks/useTheme";
import { perPlatform } from "@theme/platform";
import { GUTTER, SPACE } from "@theme/tokens";
import { TYPE } from "@theme/typography";

const HEIGHT = perPlatform({ ios: 52, android: 56 });

/** A text field that looks like the rows around it in a group: label left, text right. */
export function InputRow({
  label,
  ...input
}: { label: string } & Omit<TextInputProps, "style" | "placeholderTextColor" | "multiline">) {
  const T = useTheme();
  return (
    <View style={styles.row}>
      <View style={[styles.content, { borderBottomColor: T.border }]}>
        <AppText>{label}</AppText>
        <TextInput
          accessibilityLabel={label}
          {...input}
          placeholderTextColor={T.textFaint}
          selectionColor={T.accent}
          cursorColor={T.accentText}
          style={[styles.input, { color: T.text }]}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { paddingLeft: GUTTER },
  content: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.lg,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  input: {
    flex: 1,
    minWidth: 0,
    minHeight: HEIGHT,
    paddingVertical: SPACE.sm,
    paddingRight: GUTTER,
    fontSize: TYPE.body.fontSize,
    textAlign: "right",
  },
});
