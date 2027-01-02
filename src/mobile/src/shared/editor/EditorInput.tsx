import React from "react";
import { TextInput } from "react-native";
import type { StyleProp, TextStyle } from "react-native";
import { EDITOR_TEXT, InputText } from "@shared/editor/editorText";
import type { TextEditor } from "@shared/editor/useTextEditor";
import { useTheme } from "@shared/hooks/useTheme";

/** The input of a `TextEditor`, with every mark in its look. */
export function EditorInput({
  editor,
  placeholder,
  label,
  onFocus,
  onContentHeight,
  style,
}: {
  editor: TextEditor;
  placeholder: string;
  label: string;
  onFocus?: () => void;
  onContentHeight?: (height: number) => void;
  style?: StyleProp<TextStyle>;
}) {
  const T = useTheme();
  const { ref, spans, turn, isLate, onFocus: onInputFocus, ...input } = editor.input;
  return (
    // The child carries the styled content, so there can be no `value`. It is the shown text letter
    // for letter, and the caret stays where the text is.
    <TextInput
      {...input}
      ref={ref}
      onFocus={() => {
        onInputFocus();
        onFocus?.();
      }}
      style={[EDITOR_TEXT, { color: T.text }, style]}
      onContentSizeChange={
        onContentHeight && ((e) => onContentHeight(e.nativeEvent.contentSize.height))
      }
      placeholder={placeholder}
      placeholderTextColor={T.textFaint}
      selectionColor={T.accent}
      cursorColor={T.accentText}
      accessibilityLabel={label}
      multiline
      textAlignVertical="top"
      scrollEnabled={false}
      autoCorrect
      spellCheck
    >
      <InputText spans={spans} T={T} turn={turn} isLate={isLate} />
    </TextInput>
  );
}
