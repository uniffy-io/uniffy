import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { AppText } from "@shared/components/AppText";
import { useFills } from "@shared/components/surfaceLevel";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { SPACE } from "@theme/tokens";
import { CHROME_MAX_FONT_SCALE } from "@theme/typography";
import type { SerializedReaction } from "@features/chat/chatSerializer";
import { MESSAGE_CHIP_HEIGHT, MESSAGE_CHIP_SLOP } from "@features/chat/messageMetrics";

export function MessageReactions({
  reactions,
  alignEnd = false,
  onToggle,
  onShowReactors,
}: {
  reactions: SerializedReaction[];
  alignEnd?: boolean;
  onToggle: (emoji: string) => void;
  onShowReactors: (reaction: SerializedReaction) => void;
}) {
  const T = useTheme();
  const { control } = useFills();
  return (
    <View style={[styles.row, alignEnd && styles.rowEnd]}>
      {reactions.map((reaction) => {
        const own = reaction.currentUserReacted;
        return (
          <Touch
            key={reaction.emoji}
            style={[styles.chip, { backgroundColor: own ? T.accentSoft : control }]}
            onPress={() => onToggle(reaction.emoji)}
            onLongPress={() => onShowReactors(reaction)}
            delayLongPress={250}
            hitSlop={{ top: MESSAGE_CHIP_SLOP, bottom: MESSAGE_CHIP_SLOP }}
            accessibilityLabel={`${reaction.emoji}, ${reaction.count}`}
            accessibilityHint="Hold to see who reacted"
            accessibilityState={{ selected: own }}
          >
            <Text style={styles.emoji} maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}>
              {reaction.emoji}
            </Text>
            <AppText
              variant="footnote"
              weight="semibold"
              tone={own ? "accent" : "secondary"}
              maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
            >
              {reaction.count}
            </AppText>
          </Touch>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: SPACE.sm },
  rowEnd: { justifyContent: "flex-end" },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: MESSAGE_CHIP_HEIGHT,
    paddingHorizontal: 10,
    borderRadius: MESSAGE_CHIP_HEIGHT / 2,
  },
  emoji: { fontSize: 16, lineHeight: 20 },
});
