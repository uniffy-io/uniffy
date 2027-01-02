import { useCallback, useMemo, useRef } from "react";
import type React from "react";
import type { TextInput } from "react-native";
import {
  At,
  ChatText,
  CheckSquare,
  Code,
  CodeBlock,
  Highlighter,
  LinkSimple,
  ListBullets,
  ListNumbers,
  Minus,
  Paperclip,
  Quotes,
  Table,
  TextB,
  TextIndent,
  TextOutdent,
  TextHFour,
  TextHOne,
  TextHThree,
  TextHTwo,
  TextItalic,
  TextStrikethrough,
} from "phosphor-react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { wrapInCode } from "@shared/editor/closedBlocks";
import { formatsAt, toggleFormat, wordAt } from "@shared/editor/inlineEdits";
import { linesStateAt, moveItems, toggleLines, type LineStyle } from "@shared/editor/listEdits";
import { caretAt } from "@shared/editor/textChanges";
import { focusField } from "@shared/lib/focusField";
import type { InlineFormat } from "@shared/lib/markdownInline";
import {
  splice,
  withoutNames,
  type ShownEdit,
  type ShownText,
  type TextSelection,
} from "@shared/mentions/shownText";

export type FormatTool = {
  key: string;
  label: string;
  icon: PhosphorIcon;
  onPress: () => void;
  active?: boolean;
  busy?: boolean;
  disabled?: boolean;
};

type FormattingInput = {
  shown: ShownText;
  selection: TextSelection;
  edit: (change: (shown: ShownText, selection: TextSelection) => ShownEdit) => TextSelection;
  bodyRef: React.RefObject<TextInput | null>;
  onMention: () => void;
  onInsert: () => void;
  onTable: () => void;
  inTable: boolean;
  /** Begins a comment on the selected words. */
  onComment?: () => void;
};

/** Markdown tools of an editor, grouped the way the bar above the keyboard shows them. */
export function useFormatting({
  shown,
  selection,
  edit,
  bodyRef,
  onMention,
  onInsert,
  onTable,
  inTable,
  onComment,
}: FormattingInput): FormatTool[][] {
  const apply = useCallback(
    (change: (shown: ShownText, selection: TextSelection) => ShownEdit) =>
      focusField(bodyRef, edit(change)),
    [edit, bodyRef],
  );

  // The pair of marks that a button opened around the cursor, as long as words go into it.
  const opened = useRef<InlineFormat | null>(null);
  const toggleInline = useCallback(
    (format: InlineFormat) =>
      apply((current, range) => {
        const edit = toggleFormat(current, range, format, opened.current === format);
        opened.current = edit.opens ? format : null;
        return edit;
      }),
    [apply],
  );

  const toggleStyle = useCallback(
    (style: LineStyle) => apply((current, range) => toggleLines(current, range, style)),
    [apply],
  );

  const move = useCallback(
    (by: 1 | -1) =>
      apply(
        (current, range) => moveItems(current, range, by) ?? { shown: current, selection: range },
      ),
    [apply],
  );

  const insertLink = useCallback(
    () =>
      apply((current, { start, end }) => {
        const word = start === end ? wordAt(withoutNames(current), start) : { start, end };
        const named = word ? current : splice(current, start, end, "text");
        const range = word ?? { start, end: start + "text".length };
        const linked = splice(
          splice(named, range.end, range.end, "](url)"),
          range.start,
          range.start,
          "[",
        );
        const url = range.end + "[](".length;
        // The address is selected, so typing replaces it.
        return { shown: linked, selection: { start: url, end: url + "url".length } };
      }),
    [apply],
  );

  const insertCodeBlock = useCallback(
    () => apply((current, range) => wrapInCode(current, range)),
    [apply],
  );

  const insertRule = useCallback(
    () =>
      apply((current, { start, end }) => {
        // Right below words, the dashes would make a heading of them.
        const above = current.text.slice(0, start);
        const lead = !above || above.endsWith("\n\n") ? "" : above.endsWith("\n") ? "\n" : "\n\n";
        const rule = `${lead}---\n`;
        return {
          shown: splice(current, start, end, rule),
          selection: caretAt(start + rule.length),
        };
      }),
    [apply],
  );

  const formats = useMemo(() => formatsAt(shown, selection), [shown, selection]);
  const lines = useMemo(() => linesStateAt(shown, selection), [shown, selection]);

  const inline = (format: InlineFormat, key: string, label: string, icon: PhosphorIcon) => ({
    key,
    label,
    icon,
    onPress: () => toggleInline(format),
    active: formats.has(format),
  });
  const style = (style: LineStyle, key: string, label: string, icon: PhosphorIcon) => ({
    key,
    label,
    icon,
    onPress: () => toggleStyle(style),
    active: lines.styles.includes(style),
  });
  const isBox = lines.styles.includes("box");
  const isDone = lines.styles.includes("done");

  return [
    [
      { key: "mention", label: "Mention", icon: At, onPress: onMention },
      { key: "insert", label: "Insert a file", icon: Paperclip, onPress: onInsert },
      {
        key: "table",
        label: inTable ? "Edit the table" : "New table",
        icon: Table,
        onPress: onTable,
        active: inTable,
      },
      ...(onComment
        ? [
            {
              key: "comment",
              label: "Comment",
              icon: ChatText,
              onPress: onComment,
              disabled: selection.start === selection.end,
            },
          ]
        : []),
    ],
    [
      inline("bold", "bold", "Bold", TextB),
      inline("italic", "italic", "Italic", TextItalic),
      inline("strike", "strike", "Strikethrough", TextStrikethrough),
      inline("highlight", "highlight", "Highlight", Highlighter),
      inline("code", "code", "Code", Code),
    ],
    [
      style("bullet", "bullet", "Bulleted list", ListBullets),
      style("number", "numbered", "Numbered list", ListNumbers),
      {
        // Goes round: an open box, a ticked one, none.
        ...style(isBox || isDone ? "done" : "box", "checklist", "Checklist", CheckSquare),
        active: isBox || isDone,
      },
      {
        key: "outdent",
        label: "Move out",
        icon: TextOutdent,
        onPress: () => move(-1),
        disabled: !lines.canGoOut,
      },
      {
        key: "indent",
        label: "Move in",
        icon: TextIndent,
        onPress: () => move(1),
        disabled: !lines.canGoIn,
      },
      style("quote", "quote", "Quote", Quotes),
    ],
    [
      style("h1", "h1", "Heading 1", TextHOne),
      style("h2", "h2", "Heading 2", TextHTwo),
      style("h3", "h3", "Heading 3", TextHThree),
      style("h4", "h4", "Heading 4", TextHFour),
    ],
    [
      { key: "link", label: "Link", icon: LinkSimple, onPress: insertLink },
      { key: "codeblock", label: "Code block", icon: CodeBlock, onPress: insertCodeBlock },
      { key: "rule", label: "Divider", icon: Minus, onPress: insertRule },
    ],
  ];
}
