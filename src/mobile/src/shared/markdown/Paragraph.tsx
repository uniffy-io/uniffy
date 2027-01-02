import React, { useLayoutEffect, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import type { StyleProp, TextStyle } from "react-native";
import { useThemeContext } from "@core/providers/ThemeContext";
import { cutAtCards, loneMention } from "@shared/markdown/cardParts";
import { useMarkdownLook } from "@shared/markdown/markdownLook";
import { mentionsOf } from "@shared/markdown/markdownTree";
import type { Block } from "@shared/markdown/markdownTree";
import { RichText } from "@shared/markdown/RichText";
import { hasCard } from "@shared/mentions/cardFacts";
import { MentionCard } from "@shared/mentions/MentionCard";
import { MentionPlaceContext, useChosenLooks } from "@shared/mentions/mentionLooks";
import { SPACE } from "@theme/tokens";

type ParagraphProps = {
  block: Extract<Block, { type: "paragraph" }>;
  style?: StyleProp<TextStyle>;
  /** Lines of a list stand closer than cards should. */
  inList?: boolean;
  /** Reports the widest line of the words, and 0 for a paragraph that takes the whole width. */
  onWidth?: (widestLine: number) => void;
};

/**
 * The words of a paragraph or a list item. A mention that stands alone in it is a card where the
 * reader wants cards, any other one on request. A card is no text, so it cuts the words in two.
 */
export function Paragraph({ block, style, inList, onWidth }: ParagraphProps) {
  const { place } = useMarkdownLook();
  const { mentionDisplay } = useThemeContext();
  const urns = useMemo(
    () => (place ? mentionsOf([block]).flatMap(({ urn }) => (hasCard(urn) ? [urn] : [])) : []),
    [place, block],
  );
  const lookOf = useChosenLooks(place, urns);
  const parts = useMemo(() => {
    const alone = loneMention(block.children)?.urn;
    const isCard = (urn: string) =>
      hasCard(urn) && (lookOf(urn) ?? (urn === alone ? mentionDisplay : "text")) === "card";
    return urns.some(isCard) ? cutAtCards(block.children, isCard) : null;
  }, [block, urns, lookOf, mentionDisplay]);

  const hasCards = parts !== null;
  useLayoutEffect(() => {
    if (hasCards) onWidth?.(0);
  }, [hasCards, onWidth]);

  if (!place || urns.length === 0) {
    return <RichText words={block.children} style={style} onWidth={onWidth} />;
  }
  return (
    <MentionPlaceContext.Provider value={place}>
      {parts ? (
        <View style={[styles.parts, inList && styles.inList]}>
          {parts.map((part, i) =>
            part.type === "card" ? (
              <MentionCard
                key={`${i}:${part.urn}`}
                urn={part.urn}
                label={part.label}
                place={place}
              />
            ) : (
              <RichText key={i} words={part.words} style={style} />
            ),
          )}
        </View>
      ) : (
        <RichText words={block.children} style={style} onWidth={onWidth} />
      )}
    </MentionPlaceContext.Provider>
  );
}

const styles = StyleSheet.create({
  parts: { gap: SPACE.sm },
  inList: { marginVertical: SPACE.xs },
});
