import React, { useEffect } from "react";
import { StyleSheet, View } from "react-native";
import type { StyleProp, ViewStyle } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { CaretDown } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { useFills } from "@shared/components/surfaceLevel";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { perPlatform } from "@theme/platform";
import { DURATION, GUTTER, SPACE, TOUCH } from "@theme/tokens";
import { TYPE } from "@theme/typography";

// Grows into the gap above, because the row below takes the touches on itself.
const ACTION_SLOP = {
  top: perPlatform(TOUCH) - TYPE.footnote.lineHeight - SPACE.sm,
  bottom: SPACE.sm,
  left: SPACE.md,
  right: GUTTER,
};

export type SectionHeaderProps = {
  title: string;
  count?: number;
  /** A small fact in front of the action. */
  aside?: React.ReactNode;
  action?: { label: string; onPress: () => void; accessibilityLabel?: string };
  /** An icon button in place of a text action. */
  trailing?: React.ReactNode;
  collapsed?: boolean;
  onToggle?: () => void;
  onLongPress?: () => void;
  style?: StyleProp<ViewStyle>;
};

/** Names the rows below it. With `onToggle` it folds them. */
export function SectionHeader({
  title,
  count,
  aside,
  action,
  trailing,
  collapsed = false,
  onToggle,
  onLongPress,
  style,
}: SectionHeaderProps) {
  const { background } = useFills();
  const moreLabel = `More options for ${title}`;
  const label = (
    <>
      {onToggle ? <FoldMark collapsed={collapsed} /> : null}
      <AppText
        variant="footnote"
        tone="secondary"
        weight="semibold"
        numberOfLines={1}
        style={styles.title}
      >
        {title}
      </AppText>
      {count === undefined ? null : (
        <AppText variant="footnote" tone="secondary">
          {count}
        </AppText>
      )}
    </>
  );

  return (
    <View
      style={[
        styles.row,
        { backgroundColor: background },
        onToggle || trailing ? styles.tall : null,
        style,
      ]}
    >
      {onToggle || onLongPress ? (
        <Touch
          onPress={onToggle}
          onLongPress={onLongPress}
          accessibilityRole="button"
          accessibilityLabel={count === undefined ? title : `${title}, ${count}`}
          accessibilityState={onToggle ? { expanded: !collapsed } : undefined}
          accessibilityActions={onLongPress ? [{ name: "more", label: moreLabel }] : undefined}
          onAccessibilityAction={(event) => {
            if (event.nativeEvent.actionName === "more") onLongPress?.();
          }}
          style={[styles.label, styles.toggle]}
        >
          {label}
        </Touch>
      ) : (
        <View style={styles.label} accessibilityRole="header">
          {label}
        </View>
      )}
      {aside ? <View style={styles.aside}>{aside}</View> : null}
      {action ? (
        <Touch
          onPress={action.onPress}
          accessibilityRole="button"
          accessibilityLabel={action.accessibilityLabel ?? `${action.label}, ${title}`}
          hitSlop={ACTION_SLOP}
        >
          <AppText variant="footnote" tone="accent" weight="semibold">
            {action.label}
          </AppText>
        </Touch>
      ) : null}
      {trailing ? <View style={styles.trailing}>{trailing}</View> : null}
    </View>
  );
}

function FoldMark({ collapsed }: { collapsed: boolean }) {
  const T = useTheme();
  const turn = useSharedValue(collapsed ? 1 : 0);
  useEffect(() => {
    turn.set(withTiming(collapsed ? 1 : 0, { duration: DURATION.base }));
  }, [collapsed, turn]);
  const style = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.get() * -90}deg` }] }));
  return (
    <Animated.View style={style}>
      <CaretDown size={14} color={T.textDim} weight="bold" />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  row: {
    // Covers the line of the row above, which belongs between rows only.
    marginTop: -StyleSheet.hairlineWidth,
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.md,
    minHeight: 26,
    paddingBottom: SPACE.sm,
    paddingHorizontal: GUTTER,
  },
  tall: { minHeight: perPlatform(TOUCH), paddingBottom: 0 },
  label: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 },
  toggle: { alignSelf: "stretch" },
  title: { flexShrink: 1 },
  // A face is higher than the line, which keeps its height.
  aside: { marginVertical: -SPACE.sm },
  trailing: { marginRight: -SPACE.md },
});
