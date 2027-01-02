import React from "react";
import { StyleSheet, Text } from "react-native";
import { BottomSheet } from "@shared/components/BottomSheet";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetScroll } from "@shared/components/SheetScroll";
import { Touch } from "@shared/components/Touch";
import { columnWidth } from "@shared/lib/columnWidth";
import { perPlatform } from "@theme/platform";
import { SPACE, TOUCH } from "@theme/tokens";

const COLUMNS = 7;

const EMOJI_PALETTE = [
  "👍",
  "👎",
  "❤️",
  "🔥",
  "🎉",
  "😂",
  "😍",
  "🤔",
  "👀",
  "🙏",
  "✅",
  "❌",
  "💯",
  "🚀",
  "👏",
  "🙌",
  "😎",
  "😅",
  "😢",
  "😡",
  "🥳",
  "🤩",
  "😴",
  "🤝",
  "💪",
  "✨",
  "⭐",
  "💡",
  "📌",
  "⚡",
  "🎯",
  "🐛",
  "🔧",
  "📝",
  "💬",
  "👋",
  "🤞",
  "🫡",
  "😬",
  "🤯",
];

export function EmojiPickerSheet({
  visible,
  onClose,
  onPick,
}: {
  visible: boolean;
  onClose: () => void;
  onPick: (emoji: string) => void;
}) {
  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader title="Emoji" />
      <SheetScroll contentContainerStyle={styles.grid}>
        {EMOJI_PALETTE.map((emoji) => (
          <Touch
            key={emoji}
            style={styles.cell}
            onPress={() => onPick(emoji)}
            accessibilityLabel={emoji}
          >
            <Text style={styles.emoji} allowFontScaling={false}>
              {emoji}
            </Text>
          </Touch>
        ))}
      </SheetScroll>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: "row", flexWrap: "wrap", paddingHorizontal: SPACE.sm },
  cell: {
    width: columnWidth(COLUMNS),
    height: perPlatform(TOUCH) + SPACE.xs,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  emoji: { fontSize: 28, lineHeight: 36 },
});
