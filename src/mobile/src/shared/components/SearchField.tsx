import React, { useImperativeHandle, useRef } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import type { StyleProp, TextInputProps, ViewStyle } from "react-native";
import { MagnifyingGlass, XCircle } from "phosphor-react-native";
import { IconButton } from "@shared/components/IconButton";
import { useFills } from "@shared/components/surfaceLevel";
import { useAutoFocus } from "@shared/hooks/useAutoFocus";
import { useTheme } from "@shared/hooks/useTheme";
import { perPlatform } from "@theme/platform";
import { RADIUS, SPACE, TOUCH } from "@theme/tokens";
import { TYPE } from "@theme/typography";

const HEIGHT = perPlatform(TOUCH);

type SearchFieldProps = {
  value: string;
  onChangeText: (text: string) => void;
  placeholder: string;
  style?: StyleProp<ViewStyle>;
  ref?: React.Ref<TextInput>;
} & Pick<
  TextInputProps,
  "autoFocus" | "autoCapitalize" | "onSubmitEditing" | "onFocus" | "onBlur" | "testID"
>;

/** Filters what is below it, in a sheet or a page. Search of a whole screen sits in its header. */
export function SearchField({
  value,
  onChangeText,
  placeholder,
  autoCapitalize = "none",
  autoFocus,
  style,
  ref,
  ...input
}: SearchFieldProps) {
  const field = useRef<TextInput>(null);
  useImperativeHandle(ref, () => field.current as TextInput, []);
  const focusesItself = useAutoFocus(field, autoFocus);
  const T = useTheme();
  const fills = useFills();
  return (
    <View style={[styles.field, { backgroundColor: fills.control }, style]}>
      <MagnifyingGlass size={20} color={T.textDim} />
      <TextInput
        {...input}
        ref={field}
        autoFocus={focusesItself}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={T.textFaint}
        selectionColor={T.accent}
        cursorColor={T.accentText}
        accessibilityLabel={placeholder}
        autoCapitalize={autoCapitalize}
        autoCorrect={false}
        returnKeyType="search"
        style={[styles.input, { color: T.text }]}
      />
      {value.length > 0 ? (
        <IconButton
          icon={XCircle}
          iconSize={20}
          label="Clear search"
          tone="secondary"
          onPress={() => onChangeText("")}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  field: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: HEIGHT,
    paddingLeft: 14,
    borderRadius: RADIUS.chip,
  },
  input: {
    flex: 1,
    minWidth: 0,
    minHeight: HEIGHT,
    padding: 0,
    paddingRight: SPACE.sm,
    fontSize: TYPE.body.fontSize,
  },
});
