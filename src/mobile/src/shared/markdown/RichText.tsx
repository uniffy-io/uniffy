import React, { useMemo, useRef } from "react";
import { Text } from "react-native";
import type { StyleProp, TextLayoutEvent, TextProps, TextStyle } from "react-native";
import { AppText } from "@shared/components/AppText";
import { useFills } from "@shared/components/surfaceLevel";
import { useTheme } from "@shared/hooks/useTheme";
import { FootnoteMark, MarkedWords } from "@shared/markdown/FootnoteJumps";
import { formulaWords } from "@shared/markdown/formulaWords";
import { footnotesIn, mediaName, plainText } from "@shared/markdown/markdownTree";
import type { Inline } from "@shared/markdown/markdownTree";
import { READING_LINE_HEIGHT, useMarkdownLook } from "@shared/markdown/markdownLook";
import { openLink, openMedia } from "@shared/markdown/openLink";
import { TagWord } from "@shared/markdown/TagWord";
import { CommentWords, useWordTools } from "@shared/markdown/wordTools";
import { spokenActionProps } from "@shared/lib/spokenActions";
import { highlightFill } from "@shared/mentions/highlight";
import { Mention } from "@shared/mentions/Mention";
import type { TextMention } from "@shared/mentions/mentionText";
import { useMentionActions } from "@shared/mentions/useMentionActions";
import { isIOS } from "@theme/platform";
import { FONT, MONO, TYPE } from "@theme/typography";
import type { TypeVariant } from "@theme/typography";

// A short formula stays on one line.
const UNBROKEN_FORMULA = 20;

type Paint = {
  T: ReturnType<typeof useTheme>;
  codeFill?: string;
  codeSize: number;
  /** The words stand in a link, which keeps its tap. */
  linked?: boolean;
  onHold?: () => void;
};

function CodeWord({ text, paint }: { text: string; paint: Paint }) {
  return (
    <Text
      style={{
        fontFamily: MONO,
        fontSize: paint.codeSize,
        backgroundColor: paint.codeFill,
        color: paint.T.text,
      }}
    >
      {text}
    </Text>
  );
}

/** Nested text and no views, so everything wraps with its sentence. */
function paintWords(words: readonly Inline[], paint: Paint): React.ReactNode[] {
  const { T } = paint;
  return words.map((word, i) => {
    switch (word.type) {
      case "text":
        return word.text;
      case "break":
        return "\n";
      case "strong":
        return (
          <Text key={i} style={{ fontWeight: FONT.semibold }}>
            {paintWords(word.children, paint)}
          </Text>
        );
      case "emphasis":
        return (
          <Text key={i} style={{ fontStyle: "italic" }}>
            {paintWords(word.children, paint)}
          </Text>
        );
      case "strike":
        return (
          <Text key={i} style={{ textDecorationLine: "line-through", color: T.textDim }}>
            {paintWords(word.children, paint)}
          </Text>
        );
      case "underline":
        return (
          <Text key={i} style={{ textDecorationLine: "underline" }}>
            {paintWords(word.children, paint)}
          </Text>
        );
      case "highlight":
        return (
          <Text key={i} style={{ backgroundColor: highlightFill(word.color), color: T.text }}>
            {paintWords(word.children, paint)}
          </Text>
        );
      case "comment":
        return (
          <CommentWords key={i} ids={word.ids} quiet={paint.linked} onHold={paint.onHold}>
            {paintWords(word.children, { ...paint, codeFill: undefined })}
          </CommentWords>
        );
      case "math": {
        const formula = formulaWords(word.text);
        if (!formula) return <CodeWord key={i} text={word.text} paint={paint} />;
        const space = plainText([word]).length > UNBROKEN_FORMULA ? " " : "\u00a0";
        return (
          <Text key={i}>
            {formula.map(({ text, slanted }, part) => (
              <Text key={part} style={{ fontStyle: slanted ? "italic" : "normal" }}>
                {text.replaceAll(" ", space)}
              </Text>
            ))}
          </Text>
        );
      }
      case "code":
        return <CodeWord key={i} text={word.text} paint={paint} />;
      case "link":
        return (
          <Text
            key={i}
            style={{ color: T.accentText, textDecorationLine: "underline" }}
            onPress={() => openLink(word.url)}
            accessibilityRole="link"
          >
            {paintWords(word.children, { ...paint, linked: true })}
          </Text>
        );
      case "mention":
        return <Mention key={i} urn={word.urn} label={word.label} />;
      case "tag":
        return <TagWord key={i} name={word.name} />;
      case "footnote":
        return <FootnoteMark key={i} label={word.label} />;
      case "media":
        return (
          <Text
            key={i}
            style={{ color: T.accentText }}
            onPress={() => openMedia(word.media.url)}
            accessibilityRole="link"
          >
            {mediaName(word.media)}
          </Text>
        );
    }
  });
}

function mentionsOf(words: readonly Inline[]): TextMention[] {
  return words.flatMap((word) => {
    if (word.type === "mention") return [{ urn: word.urn, label: word.label }];
    return "children" in word ? mentionsOf(word.children) : [];
  });
}

type RichTextProps = Pick<TextProps, "accessibilityRole"> & {
  words: readonly Inline[];
  variant?: TypeVariant;
  style?: StyleProp<TextStyle>;
  /** Reports the widest line once the text is laid out. */
  onWidth?: (widestLine: number) => void;
};

/** A paragraph, a heading or a cell. */
export const RichText = React.memo(function RichText({
  words,
  variant = "body",
  style,
  onWidth,
  accessibilityRole,
}: RichTextProps) {
  const T = useTheme();
  const fills = useFills();
  const { density, quoted } = useMarkdownLook();
  const mentionActions = useMentionActions(mentionsOf(words));
  const footnotes = useMemo(() => footnotesIn(words), [words]);
  const view = useRef<Text>(null);
  const tools = useWordTools(view, words);
  const reportWidth = onWidth
    ? (event: TextLayoutEvent) => {
        const widest = Math.max(0, ...event.nativeEvent.lines.map((line) => line.width));
        if (widest > 0) onWidth(widest);
      }
    : undefined;
  const text = (
    <AppText
      ref={view}
      variant={variant}
      tone={quoted ? "secondary" : "primary"}
      style={[variant === "body" && { lineHeight: READING_LINE_HEIGHT[density] }, style]}
      // Android otherwise evens out the lines, which looks like a break in the middle of a sentence.
      textBreakStrategy="simple"
      onTextLayout={reportWidth}
      // A keyboard cannot hold, and Android would scroll to the words that take its focus.
      accessible={isIOS ? undefined : false}
      onLongPress={tools.onHold}
      suppressHighlighting
      accessibilityRole={accessibilityRole}
      {...spokenActionProps([...mentionActions, ...tools.actions])}
    >
      {paintWords(words, {
        T,
        codeFill: fills.pressed,
        codeSize: TYPE[variant].fontSize - 2,
        onHold: tools.onHold,
      })}
    </AppText>
  );
  return footnotes.length > 0 ? <MarkedWords labels={footnotes}>{text}</MarkedWords> : text;
});
