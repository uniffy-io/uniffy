import React, { useEffect, useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";
import type { ViewStyle } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { Check } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import type { HeaderMenuItem, HeaderMenuSection } from "@shared/components/screenHeaderTypes";
import { SurfaceLevelContext } from "@shared/components/surfaceLevel";
import { Touch } from "@shared/components/Touch";
import { useModalTurn } from "@shared/hooks/useModalTurn";
import { useTheme } from "@shared/hooks/useTheme";
import { useWindowInsets } from "@shared/navigation/windowInsets";
import { withAlpha } from "@theme/colorUtils";
import { floatingShadow } from "@theme/shadow";
import { DURATION, RADIUS, SPACE, TOUCH } from "@theme/tokens";

const MIN_WIDTH = 220;
const MAX_WIDTH = 280;
const EDGE = SPACE.sm;
const GAP = SPACE.xs;
// With less room than this below its button the menu opens upward.
const MIN_ROOM = 260;

export type MenuAnchor = { x: number; y: number; width: number; height: number };

type OverflowMenuProps = {
  sections: HeaderMenuSection[];
  /** The button that opened it, in window coordinates. */
  anchor: MenuAnchor;
  onClose: () => void;
};

type Frame = { width: number; height: number };

/** The menu of a button, next to it. Mounted while it is open. */
export function OverflowMenu({ sections, anchor, onClose }: OverflowMenuProps) {
  const T = useTheme();
  const insets = useWindowInsets();
  // The size of the window as the system reports it can leave out the system bars. The modal
  // itself always covers them.
  const [frame, setFrame] = useState<Frame | null>(null);
  const shown = useSharedValue(0);
  const { slot, stage, modalProps } = useModalTurn(true);

  // The modal around closes. The menu goes with it, without a motion of its own.
  useEffect(() => {
    if (stage === "leaving") slot.contentLeft();
  }, [slot, stage]);

  useEffect(() => {
    if (frame) shown.set(withTiming(1, { duration: DURATION.fast }));
  }, [frame, shown]);

  const style = useAnimatedStyle(() => ({
    opacity: shown.get(),
    transform: [{ scale: 0.92 + shown.get() * 0.08 }],
  }));

  const filled = sections.filter((section) => section.items.length > 0);

  if (stage === "hidden") return null;

  return (
    <Modal
      {...modalProps}
      transparent
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onClose}
    >
      <View
        style={StyleSheet.absoluteFill}
        onLayout={(event) => {
          const { width, height } = event.nativeEvent.layout;
          setFrame({ width, height });
        }}
      >
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessibilityLabel="Close menu"
        />
        {frame ? (
          <Animated.View
            accessibilityRole="menu"
            accessibilityViewIsModal
            style={[
              styles.menu,
              floatingShadow(3),
              { backgroundColor: T.surfaceHover },
              placeMenu(anchor, frame, insets),
              style,
            ]}
          >
            <SurfaceLevelContext.Provider value="raised">
              <ScrollView bounces={false} contentContainerStyle={styles.content}>
                {filled.map((section, index) => (
                  <View
                    key={section.title ?? index}
                    style={
                      index > 0
                        ? [styles.nextSection, { borderTopColor: withAlpha(T.outline, 0.4) }]
                        : undefined
                    }
                  >
                    {section.title ? (
                      <AppText
                        variant="footnote"
                        tone="secondary"
                        weight="semibold"
                        style={styles.sectionTitle}
                      >
                        {section.title}
                      </AppText>
                    ) : null}
                    {section.items.map((item) => (
                      <MenuRow
                        key={item.key}
                        item={item}
                        onPress={() => {
                          onClose();
                          slot.afterwards(item.onPress);
                        }}
                      />
                    ))}
                  </View>
                ))}
              </ScrollView>
            </SurfaceLevelContext.Provider>
          </Animated.View>
        ) : null}
      </View>
    </Modal>
  );
}

function placeMenu(
  anchor: MenuAnchor,
  frame: Frame,
  insets: { top: number; bottom: number },
): ViewStyle {
  const atEnd = anchor.x + anchor.width / 2 > frame.width / 2;
  const below = anchor.y + anchor.height + GAP;
  const roomBelow = frame.height - insets.bottom - EDGE - below;
  const roomAbove = anchor.y - GAP - insets.top - EDGE;
  const upward = roomBelow < MIN_ROOM && roomAbove > roomBelow;
  return {
    ...(atEnd
      ? { right: Math.max(EDGE, frame.width - anchor.x - anchor.width) }
      : { left: Math.max(EDGE, anchor.x) }),
    ...(upward ? { bottom: frame.height - anchor.y + GAP } : { top: below }),
    maxHeight: upward ? roomAbove : roomBelow,
    transformOrigin: `${upward ? "bottom" : "top"} ${atEnd ? "right" : "left"}`,
  };
}

function MenuRow({ item, onPress }: { item: HeaderMenuItem; onPress: () => void }) {
  const T = useTheme();
  const Icon = item.icon?.Icon;
  const ink = item.disabled ? T.textFaint : item.destructive ? T.red : T.text;
  return (
    <Touch
      feedback="highlight"
      disabled={item.disabled}
      onPress={onPress}
      accessibilityRole="menuitem"
      accessibilityState={{ disabled: item.disabled, selected: item.selected }}
      testID={`menu-${item.key}`}
      style={styles.row}
    >
      {Icon ? (
        <Icon
          size={22}
          color={item.disabled ? T.textFaint : item.destructive ? T.red : T.textDim}
        />
      ) : null}
      <View style={styles.labels}>
        <AppText numberOfLines={2} style={{ color: ink }}>
          {item.label}
        </AppText>
        {item.subtitle ? (
          <AppText variant="footnote" tone="secondary" numberOfLines={2}>
            {item.subtitle}
          </AppText>
        ) : null}
      </View>
      {item.selected ? <Check size={20} color={T.accentText} weight="bold" /> : null}
    </Touch>
  );
}

const styles = StyleSheet.create({
  menu: {
    position: "absolute",
    minWidth: MIN_WIDTH,
    maxWidth: MAX_WIDTH,
    borderRadius: RADIUS.menu,
    overflow: "hidden",
  },
  content: { paddingVertical: SPACE.sm },
  nextSection: {
    borderTopWidth: StyleSheet.hairlineWidth,
    marginTop: SPACE.sm,
    paddingTop: SPACE.sm,
  },
  sectionTitle: { paddingHorizontal: SPACE.lg, paddingTop: SPACE.xs, paddingBottom: SPACE.xs },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.md,
    minHeight: TOUCH.android,
    paddingHorizontal: SPACE.lg,
    paddingVertical: SPACE.xs,
  },
  labels: { flex: 1, minWidth: 0 },
});
