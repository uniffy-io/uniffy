import React, { useContext } from "react";
import { ActivityIndicator, Keyboard, ScrollView, StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import {
  KeyboardStickyView,
  useReanimatedKeyboardAnimation,
} from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { CaretDown } from "phosphor-react-native";
import { GlassSurface } from "@shared/components/GlassSurface";
import { IconButton } from "@shared/components/IconButton";
import { SurfaceLevelContext } from "@shared/components/surfaceLevel";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { CallStripHeightContext } from "@shared/navigation/keyboardOffset";
import type { FormatTool } from "@shared/editor/useFormatting";
import { isIOS, perPlatform } from "@theme/platform";
import { RADIUS, SPACE, TOUCH } from "@theme/tokens";

const TARGET = perPlatform(TOUCH);
const MARK = 36;
const GAP = SPACE.sm;

/** What the bar covers above the keyboard, its margins included. */
export const FORMAT_BAR_BLOCK = TARGET + GAP * 2;

/**
 * Room for the bar at the end of the text. iOS scrolls its caret clear of a content inset, so there
 * the text runs behind the glass. Android only knows the bounds of the scroll view, so it ends
 * above the bar.
 */
export function FormatBarSpacer({ shown }: { shown: boolean }) {
  const { progress } = useReanimatedKeyboardAnimation();
  const style = useAnimatedStyle(
    () => ({ height: isIOS ? 0 : Math.max(progress.value, shown ? 1 : 0) * FORMAT_BAR_BLOCK }),
    [shown],
  );
  return <Animated.View style={style} pointerEvents="none" />;
}

/**
 * Formatting tools of an editor. They ride on the keyboard, or rest at the bottom edge while
 * a hardware keyboard types.
 */
export function FormatBar({
  groups,
  disabled,
  shown,
}: {
  groups: FormatTool[][];
  disabled: boolean;
  shown: boolean;
}) {
  const T = useTheme();
  const insets = useSafeAreaInsets();
  const strip = useContext(CallStripHeightContext);

  return (
    <KeyboardStickyView
      offset={{ closed: shown ? -insets.bottom : FORMAT_BAR_BLOCK * 2, opened: strip }}
      style={styles.dock}
      pointerEvents="box-none"
      accessibilityElementsHidden={!shown}
      importantForAccessibility={shown ? "auto" : "no-hide-descendants"}
      testID="format-bar"
    >
      <GlassSurface radius={TARGET / 2} interactive elevation="raised">
        <SurfaceLevelContext.Provider value="raised">
          <View style={styles.bar}>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              keyboardShouldPersistTaps="always"
              contentContainerStyle={styles.tools}
            >
              {groups.map((tools, index) => (
                <View key={tools[0].key} style={styles.group}>
                  {index > 0 ? (
                    <View style={[styles.divider, { backgroundColor: T.outline }]} />
                  ) : null}
                  {tools.map((tool) => (
                    <FormatButton
                      key={tool.key}
                      tool={tool}
                      disabled={disabled || !!tool.disabled}
                    />
                  ))}
                </View>
              ))}
            </ScrollView>
            <View style={[styles.divider, styles.end, { backgroundColor: T.outline }]} />
            <IconButton
              icon={CaretDown}
              iconSize={20}
              tone="secondary"
              label="Hide keyboard"
              onPress={() => Keyboard.dismiss()}
            />
          </View>
        </SurfaceLevelContext.Provider>
      </GlassSurface>
    </KeyboardStickyView>
  );
}

function FormatButton({ tool, disabled }: { tool: FormatTool; disabled: boolean }) {
  const T = useTheme();
  const { icon: Icon, active = false, busy = false } = tool;
  return (
    <Touch
      onPress={tool.onPress}
      disabled={disabled || busy}
      accessibilityLabel={tool.label}
      accessibilityState={{ selected: active, disabled, busy }}
      testID={`format-${tool.key}`}
      style={styles.target}
    >
      <View style={[styles.mark, active && { backgroundColor: T.accentSoft }]}>
        {busy ? (
          <ActivityIndicator size="small" color={T.textDim} />
        ) : (
          <Icon size={22} color={disabled ? T.textFaint : active ? T.accentText : T.text} />
        )}
      </View>
    </Touch>
  );
}

const styles = StyleSheet.create({
  dock: { position: "absolute", left: 0, right: 0, bottom: 0, padding: GAP },
  // The tools scroll under the round ends. The glass itself is not clipped.
  bar: {
    flexDirection: "row",
    height: TARGET,
    borderRadius: TARGET / 2,
    borderCurve: "continuous",
    overflow: "hidden",
  },
  tools: { paddingHorizontal: SPACE.sm },
  group: { flexDirection: "row", alignItems: "center" },
  divider: { width: StyleSheet.hairlineWidth, height: 20, marginHorizontal: SPACE.xs },
  end: { alignSelf: "center", marginHorizontal: 0 },
  target: { width: TARGET, height: TARGET, alignItems: "center", justifyContent: "center" },
  mark: {
    width: MARK,
    height: MARK,
    borderRadius: RADIUS.tile,
    borderCurve: "continuous",
    alignItems: "center",
    justifyContent: "center",
  },
});
