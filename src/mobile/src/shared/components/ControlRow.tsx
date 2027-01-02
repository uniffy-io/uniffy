import React from "react";
import { StyleSheet, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useFills } from "@shared/components/surfaceLevel";
import { withAlpha } from "@theme/colorUtils";
import { GUTTER, SPACE } from "@theme/tokens";

/** Height of the row under a header, for screens that place something below a fixed one. */
export const CONTROL_ROW_HEIGHT = 52;

const START = { x: 0, y: 0 };
const END = { x: 1, y: 0 };

type ControlRowProps = {
  /** A `SegmentedControl`, a `ChipRow` or a period stepper. Never two of them. */
  children: React.ReactNode;
  /** One icon button at the end, for example a filter with its count. */
  trailing?: React.ReactNode;
};

/**
 * The only row a screen may have under its header. `ScreenList` takes it as `controlRow` and
 * scrolls it away, a canvas keeps it fixed.
 */
export function ControlRow({ children, trailing }: ControlRowProps) {
  const { background } = useFills();
  return (
    <View style={styles.row}>
      <View style={styles.body}>
        {children}
        {/* Chips slide under the button here, and a hard cut would look like an error. */}
        {trailing ? (
          <LinearGradient
            pointerEvents="none"
            colors={[withAlpha(background, 0), background]}
            start={START}
            end={END}
            style={styles.fade}
          />
        ) : null}
      </View>
      {trailing ? <View style={styles.trailing}>{trailing}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", minHeight: CONTROL_ROW_HEIGHT },
  body: { flex: 1, minWidth: 0, paddingHorizontal: GUTTER, overflow: "hidden" },
  fade: { position: "absolute", top: 0, bottom: 0, right: 0, width: GUTTER },
  trailing: { flexDirection: "row", alignItems: "center", paddingRight: SPACE.xs },
});
