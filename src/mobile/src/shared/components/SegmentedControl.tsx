import React, { useEffect, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { Check } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { useFills } from "@shared/components/surfaceLevel";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { isIOS } from "@theme/platform";
import { RADIUS, SPRING, TOUCH } from "@theme/tokens";
import { CHROME_MAX_FONT_SCALE } from "@theme/typography";

const HEIGHT = 36;
const THUMB_INSET = 2;

type SegmentItem<Value extends string> = {
  value: Value;
  label: string;
  count?: number;
  testID?: string;
};

type SegmentedControlProps<Value extends string> = {
  items: readonly SegmentItem<Value>[];
  /** A value outside of `items` means that nothing is chosen yet. */
  value: Value;
  onChange: (value: Value) => void;
  accessibilityLabel?: string;
};

/** One choice out of two or three fixed ones. Four or more belong in a `ChipRow`. */
export function SegmentedControl<Value extends string>(props: SegmentedControlProps<Value>) {
  return isIOS ? <SlidingSegments {...props} /> : <ConnectedSegments {...props} />;
}

function SegmentLabel({
  item,
  ink,
  strong,
}: {
  item: SegmentItem<string>;
  ink: string;
  strong: boolean;
}) {
  return (
    <AppText
      variant="subhead"
      weight={strong ? "semibold" : undefined}
      numberOfLines={1}
      adjustsFontSizeToFit
      minimumFontScale={0.85}
      maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
      style={[styles.label, { color: ink }]}
    >
      {item.count ? `${item.label} ${item.count}` : item.label}
    </AppText>
  );
}

function SlidingSegments<Value extends string>({
  items,
  value,
  onChange,
  accessibilityLabel,
}: SegmentedControlProps<Value>) {
  const T = useTheme();
  const fills = useFills();
  const [width, setWidth] = useState(0);
  const chosen = items.findIndex((item) => item.value === value);
  const index = Math.max(0, chosen);
  // The thumb is white in the light theme, so a white track would hide it.
  const track = fills.control === T.card && !T.isDark ? T.surfaceHover : fills.control;
  const segment = (width - THUMB_INSET * 2) / items.length;
  const position = useSharedValue(index);

  useEffect(() => {
    position.set(withSpring(index, SPRING.snap));
  }, [index, position]);

  const thumbStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: position.get() * segment }],
  }));

  return (
    <View
      accessibilityRole="tablist"
      accessibilityLabel={accessibilityLabel}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      style={[styles.track, { backgroundColor: track }]}
    >
      {width > 0 && chosen >= 0 ? (
        <Animated.View
          style={[
            styles.thumb,
            { width: segment, backgroundColor: T.isDark ? T.surfaceHigh : T.card },
            thumbStyle,
          ]}
        />
      ) : null}
      {items.map((item) => (
        <Touch
          key={item.value}
          feedback="none"
          onPress={() => onChange(item.value)}
          hitSlop={{ top: (TOUCH.ios - HEIGHT) / 2, bottom: (TOUCH.ios - HEIGHT) / 2 }}
          accessibilityRole="tab"
          accessibilityState={{ selected: item.value === value }}
          testID={item.testID}
          style={[styles.segment, styles.equal]}
        >
          <SegmentLabel item={item} ink={T.text} strong={item.value === value} />
        </Touch>
      ))}
    </View>
  );
}

function ConnectedSegments<Value extends string>({
  items,
  value,
  onChange,
  accessibilityLabel,
}: SegmentedControlProps<Value>) {
  const T = useTheme();
  const { pressed: pressedFill } = useFills();
  return (
    <View
      accessibilityRole="tablist"
      accessibilityLabel={accessibilityLabel}
      style={styles.connected}
    >
      {items.map((item, index) => {
        const selected = item.value === value;
        return (
          // The outline is lower than a finger needs, so the target is the box around it.
          <Pressable
            key={item.value}
            onPress={() => onChange(item.value)}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            testID={item.testID}
            style={styles.target}
          >
            {({ pressed }) => (
              <View
                style={[
                  styles.segment,
                  styles.outlined,
                  { borderColor: T.outline },
                  index === 0 && styles.first,
                  index === items.length - 1 && styles.last,
                  selected && { backgroundColor: T.accentSoft },
                  pressed && { backgroundColor: pressedFill },
                ]}
              >
                {selected ? <Check size={16} color={T.accentText} weight="bold" /> : null}
                <SegmentLabel
                  item={item}
                  ink={selected ? T.accentText : T.text}
                  strong={selected}
                />
              </View>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    flexDirection: "row",
    alignSelf: "stretch",
    height: HEIGHT,
    padding: THUMB_INSET,
    borderRadius: RADIUS.chip,
  },
  connected: { flexDirection: "row", alignSelf: "stretch" },
  target: { flex: 1, height: TOUCH.android, justifyContent: "center" },
  outlined: {
    height: HEIGHT,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderRightWidth: 1,
  },
  first: {
    borderLeftWidth: 1,
    borderTopLeftRadius: HEIGHT / 2,
    borderBottomLeftRadius: HEIGHT / 2,
  },
  last: { borderTopRightRadius: HEIGHT / 2, borderBottomRightRadius: HEIGHT / 2 },
  thumb: {
    position: "absolute",
    top: THUMB_INSET,
    bottom: THUMB_INSET,
    left: THUMB_INSET,
    borderRadius: RADIUS.chip,
    boxShadow: "0 1px 3px rgba(0,0,0,0.12)",
  },
  equal: { flex: 1 },
  segment: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    paddingHorizontal: 6,
  },
  label: { flexShrink: 1, textAlign: "center" },
});
