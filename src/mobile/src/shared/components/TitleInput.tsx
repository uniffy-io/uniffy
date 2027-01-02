import React from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import type { StyleProp, TextInputProps, TextStyle } from "react-native";
import { useTheme } from "@shared/hooks/useTheme";
import { oneLine } from "@shared/lib/oneLine";

// Without a letter on it, an empty line has no height.
const NO_WIDTH = "\u200B";

type TitleInputProps = Omit<
  TextInputProps,
  "multiline" | "onChangeText" | "placeholderTextColor" | "style" | "value"
> & {
  value: string;
  onChangeText: (text: string) => void;
  style: StyleProp<TextStyle>;
};

/**
 * The name of an item. It wraps, and still is one line of text, also after a paste.
 *
 * The text behind the input gives the height. Android keeps the one of the lines that a paste
 * brought, although they are gone.
 */
export function TitleInput({ value, onChangeText, placeholder, style, ...input }: TitleInputProps) {
  const T = useTheme();
  return (
    <View>
      <Text
        style={[style, styles.height]}
        textBreakStrategy="simple"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        {value || placeholder}
        {NO_WIDTH}
      </Text>
      <TextInput
        accessibilityLabel={placeholder}
        submitBehavior="blurAndSubmit"
        returnKeyType="done"
        {...input}
        multiline
        value={value}
        onChangeText={(text) => onChangeText(oneLine(text))}
        placeholder={placeholder}
        placeholderTextColor={T.textFaint}
        selectionColor={T.accent}
        cursorColor={T.accentText}
        scrollEnabled={false}
        style={[style, styles.input, { color: T.text }]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  height: { opacity: 0 },
  input: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 },
});
