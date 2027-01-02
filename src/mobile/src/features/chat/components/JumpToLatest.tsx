import React from "react";
import { StyleSheet, View } from "react-native";
import Animated, { ZoomIn } from "react-native-reanimated";
import { ArrowDown } from "phosphor-react-native";
import { CountBadge } from "@shared/components/CountBadge";
import { GlassSurface } from "@shared/components/GlassSurface";
import { IconButton } from "@shared/components/IconButton";
import { useStoreValue } from "@shared/lib/valueStore";
import type { ValueStore } from "@shared/lib/valueStore";
import { perPlatform } from "@theme/platform";
import { DURATION, SPACE, TOUCH } from "@theme/tokens";
import { COMPOSER_MARGIN } from "@features/chat/components/ComposerCard";

const SIZE = perPlatform(TOUCH);
/** What the button takes above the composer, for a transcript that shows it at rest. */
export const JUMP_SPACE = SIZE + SPACE.md;

/** Round button over the end of the transcript, once the reader is away from it. */
export function JumpToLatest({
  isAway,
  always,
  count,
  onPress,
}: {
  /** Changes while scrolling, so it does not pass through the screen. */
  isAway: ValueStore<boolean>;
  always: boolean;
  count: number;
  onPress: () => void;
}) {
  const away = useStoreValue(isAway);
  if (!away && !always) return null;
  return (
    <View style={styles.row} pointerEvents="box-none">
      <Animated.View entering={ZoomIn.duration(DURATION.fast)}>
        <GlassSurface radius={SIZE / 2} interactive elevation="raised">
          <IconButton
            icon={ArrowDown}
            label={count > 0 ? `Jump to latest, ${count} new` : "Jump to latest"}
            onPress={onPress}
            testID="jump-to-latest"
          />
        </GlassSurface>
        <CountBadge count={count} tone="accent" style={styles.badge} />
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { alignItems: "flex-end", paddingHorizontal: COMPOSER_MARGIN, paddingBottom: SPACE.md },
  badge: { position: "absolute", top: -6, right: -2 },
});
