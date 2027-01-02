import React from "react";
import { Text } from "react-native";
import { useTheme } from "@shared/hooks/useTheme";
import { CONTENT_ICON_FONT, useContentIconFont } from "@shared/mentions/contentIconFont";
import { MENTION_GLYPHS } from "@shared/mentions/mentionGlyphs";
import type { MentionGlyph } from "@shared/mentions/mentionGlyphs";
import { FONT } from "@theme/typography";

type ReferenceChipProps = {
  glyph?: MentionGlyph;
  name: string;
  /** A short live fact, quieter than the name. */
  fact?: string;
  /** `quiet` for an item the reader cannot open now, `gone` for a deleted one. */
  tone?: "live" | "quiet" | "gone";
  /** Finished or called off. */
  struck?: boolean;
  onPress?: () => void;
  onLongPress?: () => void;
};

// Keeps the icon on the line of the first word.
const FIXED_SPACE = "\u00a0";

/**
 * Link to content inside a sentence. It is nested text and not a view, icon included, so it breaks
 * over lines like any word and the full stop after it stays where it belongs.
 */
export function ReferenceChip({
  glyph,
  name,
  fact,
  tone = "live",
  struck = false,
  onPress,
  onLongPress,
}: ReferenceChipProps) {
  const T = useTheme();
  const withIcon = useContentIconFont() && glyph !== undefined;
  const color = tone === "live" ? T.accentText : T.textDim;
  return (
    <Text
      style={{ color }}
      onPress={onPress}
      onLongPress={onLongPress}
      suppressHighlighting
      // The name alone is the link. With the role on all of it, a screen reader stops at each part.
      accessibilityRole="none"
    >
      {withIcon ? (
        <Text
          style={{ fontFamily: CONTENT_ICON_FONT, fontWeight: FONT.regular, fontStyle: "normal" }}
        >
          {MENTION_GLYPHS[glyph]}
        </Text>
      ) : null}
      {withIcon ? FIXED_SPACE : null}
      <Text
        accessibilityRole={onPress ? "link" : undefined}
        style={[
          { fontWeight: tone === "gone" ? FONT.regular : FONT.medium },
          tone === "gone" && { fontStyle: "italic" },
          struck && { textDecorationLine: "line-through" },
        ]}
      >
        {name}
      </Text>
      {fact ? (
        <Text style={{ color: T.textDim, fontWeight: FONT.regular }}>
          {` ${fact.replaceAll(" ", FIXED_SPACE)}`}
        </Text>
      ) : null}
    </Text>
  );
}
