import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { BottomSheet } from "@shared/components/BottomSheet";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetScroll } from "@shared/components/SheetScroll";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { columnWidth } from "@shared/lib/columnWidth";
import { perPlatform } from "@theme/platform";
import { GUTTER, SPACE, TOUCH } from "@theme/tokens";

const COLUMNS = 7;
const CELL = perPlatform(TOUCH);

// Emoji only. Web additionally offers a curated Phosphor set, but those names
// resolve through a web-only component registry, so mirroring them here would
// render blanks on device. The emoji set mirrors the web picker's
// COMMON_EMOJIS (icon-picker/iconConstants.ts) so both platforms offer the
// same values for `icon.value`.
const EMOJIS = [
  // Work & Productivity
  "📝",
  "📋",
  "📌",
  "💡",
  "🎯",
  "✅",
  "📊",
  "💼",
  // Status & Reactions
  "⭐",
  "❤️",
  "🔥",
  "⚡",
  "🌟",
  "💎",
  "✨",
  "👍",
  // Categories
  "📁",
  "🏷️",
  "🔖",
  "📚",
  "🗂️",
  "📂",
  "🔑",
  "🔒",
  // Creative
  "🎨",
  "🎵",
  "📷",
  "🎬",
  "🎮",
  "🎧",
  "🖼️",
  "🎭",
  // Nature & Objects
  "🌈",
  "☀️",
  "🌙",
  "🌻",
  "🌸",
  "🍀",
  "🌊",
  "🔮",
  // People & Activities
  "🚀",
  "🏆",
  "🎁",
  "🎉",
  "🎊",
  "💪",
  "🙌",
  "👏",
  // Food & Drink
  "☕",
  "🍕",
  "🍔",
  "🍎",
  "🍰",
  "🍩",
  "🥤",
  "🍿",
  // Travel
  "✈️",
  "🚗",
  "🏠",
  "🌍",
  "🗺️",
  "🏝️",
  "🏔️",
  "🌆",
];

export function NoteIconSheet({
  visible,
  onClose,
  current,
  onSelect,
  onClear,
}: {
  visible: boolean;
  onClose: () => void;
  current?: string;
  onSelect: (emoji: string) => void;
  onClear: () => void;
}) {
  const T = useTheme();

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader
        title="Icon"
        actions={current ? [{ label: "Remove", tone: "muted", onPress: onClear }] : undefined}
      />

      <SheetScroll contentContainerStyle={styles.grid}>
        {EMOJIS.map((emoji) => {
          const active = current === emoji;
          return (
            <View key={emoji} style={styles.slot}>
              <Touch
                onPress={() => onSelect(emoji)}
                accessibilityLabel={emoji}
                accessibilityState={{ selected: active }}
                style={[styles.cell, active && { backgroundColor: T.accentSoft }]}
              >
                <Text allowFontScaling={false} style={styles.emoji}>
                  {emoji}
                </Text>
              </Touch>
            </View>
          );
        })}
      </SheetScroll>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    rowGap: SPACE.xs,
    paddingHorizontal: GUTTER - SPACE.xs,
    paddingBottom: SPACE.sm,
  },
  slot: { width: columnWidth(COLUMNS), alignItems: "center" },
  cell: {
    width: CELL,
    height: CELL,
    borderRadius: CELL / 2,
    alignItems: "center",
    justifyContent: "center",
  },
  emoji: { fontSize: 28 },
});
