import React, { useContext } from "react";
import { StyleSheet, Text, View } from "react-native";
import { KeyboardStickyView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { EditorInput } from "@shared/editor/EditorInput";
import { EditorSheets } from "@shared/editor/EditorSheets";
import { EDITOR_TEXT } from "@shared/editor/editorText";
import { FORMAT_BAR_BLOCK, FormatBar } from "@shared/editor/FormatBar";
import type { EditorFieldText } from "@shared/editor/useEditorField";
import { useMentionSearch } from "@shared/mentions/mentionSearch";
import { CallStripHeightContext } from "@shared/navigation/keyboardOffset";
import { GUTTER, SPACE } from "@theme/tokens";

const LINES = 3;
// Without a letter on it, a last empty line has no height.
const NO_WIDTH = "\u200B";

/**
 * A Markdown text in a form. It draws no box, the `ListGroup` around it does.
 *
 * The text behind the input gives the height. Android measures an input without the line that an
 * Enter just began, and then scrolls the first line out of it.
 */
export function EditorField({ text, placeholder }: { text: EditorFieldText; placeholder: string }) {
  const { editor } = text;
  return (
    <View {...editor.touch}>
      <Text
        style={[styles.text, styles.height]}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        {editor.input.spans.map(({ text: letters, style }, i) => (
          <Text key={i} style={style}>
            {letters}
          </Text>
        ))}
        {NO_WIDTH}
      </Text>
      <EditorInput
        editor={editor}
        placeholder={placeholder}
        label="Description"
        style={[styles.text, styles.input]}
      />
    </View>
  );
}

/** The tools of an `EditorField`. They stand after the scroll view of the form and lie over its end. */
export function EditorFieldTools({ text }: { text: EditorFieldText }) {
  const { FieldSuggestions } = useMentionSearch();
  const insets = useSafeAreaInsets();
  const strip = useContext(CallStripHeightContext);
  const { editor, setListHeight } = text;
  const { shown, selection, edit, input, tools, editable, inText, writing } = editor;
  return (
    <>
      {inText ? (
        <>
          <KeyboardStickyView
            offset={{ closed: -insets.bottom, opened: strip }}
            style={styles.dock}
            pointerEvents="box-none"
          >
            <FieldSuggestions
              shown={shown}
              selection={selection}
              edit={edit}
              inputRef={input.ref}
              writing={writing}
              roomBelow={FORMAT_BAR_BLOCK}
              onResize={setListHeight}
            />
          </KeyboardStickyView>
          <FormatBar groups={tools} disabled={!editable} shown />
        </>
      ) : null}
      <EditorSheets editor={editor} />
    </>
  );
}

const styles = StyleSheet.create({
  text: { paddingHorizontal: GUTTER, paddingVertical: SPACE.md },
  height: {
    ...EDITOR_TEXT,
    minHeight: EDITOR_TEXT.lineHeight * LINES + SPACE.md * 2,
    opacity: 0,
  },
  input: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 },
  dock: { position: "absolute", left: 0, right: 0, bottom: 0 },
});
