import React, { useCallback, useEffect, useRef } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { Chip } from "@shared/components/Chip";
import { CONTROL_ROW_HEIGHT } from "@shared/components/ControlRow";
import { GUTTER, SPACE } from "@theme/tokens";

type ChipItem<Value extends string> = {
  value: Value;
  label: string;
  icon?: PhosphorIcon;
  count?: number;
  testID?: string;
};

type ChipRowProps<Value extends string> = {
  items: readonly ChipItem<Value>[];
  value: Value;
  onChange: (value: Value) => void;
  accessibilityLabel?: string;
};

/**
 * One choice out of four or more, or out of a list people edit. It scrolls sideways and keeps the
 * chosen chip in view. Sits in a `ControlRow` and bleeds over its margin.
 */
export function ChipRow<Value extends string>({
  items,
  value,
  onChange,
  accessibilityLabel,
}: ChipRowProps<Value>) {
  const scroller = useRef<ScrollView>(null);
  const spans = useRef(new Map<string, { x: number; width: number }>());
  const viewport = useRef(0);

  const reveal = useCallback((target: string, animated: boolean) => {
    const span = spans.current.get(target);
    if (!span || !viewport.current) return;
    const x = Math.max(0, span.x - (viewport.current - span.width) / 2);
    scroller.current?.scrollTo({ x, animated });
  }, []);

  useEffect(() => reveal(value, true), [reveal, value]);

  return (
    <ScrollView
      ref={scroller}
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      accessibilityRole="tablist"
      accessibilityLabel={accessibilityLabel}
      style={styles.scroller}
      contentContainerStyle={styles.content}
      onLayout={(event) => {
        viewport.current = event.nativeEvent.layout.width;
        reveal(value, false);
      }}
    >
      {items.map((item) => (
        <View
          key={item.value}
          onLayout={(event) => {
            const { x, width } = event.nativeEvent.layout;
            spans.current.set(item.value, { x, width });
            if (item.value === value) reveal(value, false);
          }}
        >
          <Chip
            label={item.label}
            icon={item.icon}
            count={item.count}
            selected={item.value === value}
            onPress={() => onChange(item.value)}
            testID={item.testID}
          />
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroller: { flexGrow: 0, marginHorizontal: -GUTTER },
  // As high as the control row, or the scroller would clip the extra target of the chips.
  content: {
    minHeight: CONTROL_ROW_HEIGHT,
    paddingHorizontal: GUTTER,
    gap: SPACE.sm,
    alignItems: "center",
  },
});
