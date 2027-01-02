import React from "react";
import { Text } from "react-native";
import { sameLook, type Span } from "@shared/editor/looks";
import type { useTheme } from "@shared/hooks/useTheme";
import { perPlatform } from "@theme/platform";

/** Every character keeps one size, so the caret of the platform stays where the text is. */
export const EDITOR_TEXT = perPlatform({
  ios: { fontSize: 17, lineHeight: 26 },
  android: { fontSize: 16, lineHeight: 25 },
});

// The signs behind the first one of an emoji belong to it.
const FIRST_LETTER = /^(?:[\u{1F1E6}-\u{1F1FF}]{2}|[^](?:[\p{M}\u{1F3FB}-\u{1F3FF}]|\u200D[^])*)/u;

const SpanText = React.memo(
  function SpanText({ text, style }: Span) {
    return <Text style={style}>{text}</Text>;
  },
  (a, b) => a.text === b.text && sameLook(a.style, b.style),
);

type InputTextProps = {
  spans: readonly Span[];
  T: ReturnType<typeof useTheme>;
  /** The input keeps what was typed while this stays the same, so a key that changes nothing needs another one. */
  turn: number;
  /** The input shows the text already, and its looks can wait. */
  isLate: boolean;
};

/** The spans in the input, so places in it are the places of the shown text. */
export const InputText = React.memo(
  function InputText({ spans: [first, ...others], T, turn }: InputTextProps) {
    if (!first) return null;
    // While the input has focus, Android paints every character like the first one. So one letter
    // in front carries the color of the text. An empty span would be dropped on the way.
    const lead = {
      color: T.textBright,
      textDecorationColor: turn % 2 ? T.textBright : T.textDim,
    };
    const letter = FIRST_LETTER.exec(first.text)?.[0] ?? "";
    const rest = { ...first, text: first.text.slice(letter.length) };
    return (
      <Text>
        <SpanText text={letter} style={lead} />
        {[rest, ...others].map(({ text, style }, i) =>
          text ? <SpanText key={i} text={text} style={style} /> : null,
        )}
      </Text>
    );
  },
  (before, next) =>
    next.isLate ||
    (before.spans === next.spans && before.turn === next.turn && before.T === next.T),
);
