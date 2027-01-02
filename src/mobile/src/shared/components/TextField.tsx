import React, { useImperativeHandle, useRef, useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import type { StyleProp, TextInputProps, ViewStyle } from "react-native";
import { Eye, EyeSlash, WarningCircle } from "phosphor-react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { AnnouncedText } from "@shared/components/AnnouncedText";
import { AppText } from "@shared/components/AppText";
import { IconButton } from "@shared/components/IconButton";
import { useFills } from "@shared/components/surfaceLevel";
import { useAutoFocus } from "@shared/hooks/useAutoFocus";
import { useTheme } from "@shared/hooks/useTheme";
import { oneLine } from "@shared/lib/oneLine";
import { perPlatform } from "@theme/platform";
import { RADIUS, SPACE } from "@theme/tokens";
import { TYPE } from "@theme/typography";

const HEIGHT = 52;
const MULTILINE_HEIGHT = 112;
const FOCUS_WIDTH = 1.5;

export type TextFieldProps = Omit<TextInputProps, "style" | "placeholderTextColor"> & {
  label?: string;
  /** Replaces the help line and colors the edge. */
  error?: string | null;
  help?: string;
  leading?: PhosphorIcon;
  /** Behind the text: a unit, a fixed ending. A secret has its own button there that shows it. */
  trailing?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  ref?: React.Ref<TextInput>;
};

export function TextField({
  label,
  error,
  help,
  leading: Leading,
  trailing,
  multiline = false,
  editable = true,
  secureTextEntry = false,
  onChangeText,
  onFocus,
  onBlur,
  autoFocus,
  ref,
  style,
  ...input
}: TextFieldProps) {
  const T = useTheme();
  const fills = useFills();
  const field = useRef<TextInput>(null);
  useImperativeHandle(ref, () => field.current as TextInput, []);
  const focusesItself = useAutoFocus(field, autoFocus);
  const [focused, setFocused] = useState(false);
  const [shown, setShown] = useState(false);

  return (
    <View style={style}>
      {label ? (
        <AppText variant="footnote" tone="secondary" weight="semibold" style={styles.label}>
          {label}
        </AppText>
      ) : null}
      <View
        style={[
          styles.field,
          {
            backgroundColor: fills.control,
            borderColor: error ? T.red : focused ? T.accentText : fills.control,
          },
          multiline && styles.tall,
        ]}
      >
        {Leading ? <Leading size={20} color={T.textDim} /> : null}
        <TextInput
          accessibilityLabel={label ?? input.placeholder}
          accessibilityHint={error ?? help}
          keyboardAppearance={T.isDark ? "dark" : "light"}
          {...input}
          ref={field}
          autoFocus={focusesItself}
          secureTextEntry={secureTextEntry && !shown}
          multiline={multiline}
          editable={editable}
          placeholderTextColor={T.textFaint}
          selectionColor={T.accent}
          cursorColor={T.accentText}
          // Android keeps the line breaks of a paste, although it shows none.
          onChangeText={
            multiline || !onChangeText ? onChangeText : (text) => onChangeText(oneLine(text))
          }
          onFocus={(event) => {
            setFocused(true);
            onFocus?.(event);
          }}
          onBlur={(event) => {
            setFocused(false);
            onBlur?.(event);
          }}
          style={[
            styles.input,
            { color: editable ? T.text : T.textDim },
            multiline ? styles.multiline : null,
          ]}
        />
        {trailing}
        {secureTextEntry ? (
          <IconButton
            icon={shown ? EyeSlash : Eye}
            iconSize={22}
            tone="secondary"
            label={shown ? "Hide password" : "Show password"}
            onPress={() => setShown((current) => !current)}
            style={styles.reveal}
          />
        ) : null}
      </View>
      {error ? (
        <View style={styles.note}>
          <WarningCircle size={16} color={T.red} />
          <AnnouncedText style={[styles.noteText, { color: T.red }]}>{error}</AnnouncedText>
        </View>
      ) : help ? (
        <AppText variant="footnote" tone="secondary" style={styles.help}>
          {help}
        </AppText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // In line with the text of the field and with the title of a `ListGroup`.
  label: { marginBottom: SPACE.sm, marginHorizontal: SPACE.lg },
  field: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: HEIGHT,
    paddingHorizontal: SPACE.lg - FOCUS_WIDTH,
    borderWidth: FOCUS_WIDTH,
    borderRadius: perPlatform(RADIUS.field),
    borderCurve: "continuous",
  },
  tall: { minHeight: MULTILINE_HEIGHT, alignItems: "flex-start", paddingVertical: SPACE.md },
  // No line height: iOS shifts the text of a one line input that has one.
  input: {
    flex: 1,
    minWidth: 0,
    minHeight: HEIGHT - FOCUS_WIDTH * 2,
    padding: 0,
    fontSize: TYPE.body.fontSize,
  },
  reveal: { marginRight: -SPACE.md },
  multiline: { minHeight: 0, alignSelf: "stretch", textAlignVertical: "top" },
  help: { marginTop: SPACE.sm, marginHorizontal: SPACE.lg },
  note: { flexDirection: "row", gap: 6, marginTop: SPACE.sm, marginHorizontal: SPACE.lg },
  noteText: { ...TYPE.footnote, flex: 1 },
});
