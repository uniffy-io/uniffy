import React from "react";
import { StyleSheet, View } from "react-native";
import { GlassSurface } from "@shared/components/GlassSurface";
import { SurfaceLevelContext } from "@shared/components/surfaceLevel";
import { useBottomInset } from "@shared/navigation/barInsets";
import { useTheme } from "@shared/hooks/useTheme";
import { perPlatform } from "@theme/platform";
import { GUTTER, SPACE, TOUCH } from "@theme/tokens";

type FloatingControlsProps = {
  /** `IconButton`s of kind `plain`. */
  children: React.ReactNode;
};

/** Zoom, today and legend of a canvas, bottom right over the content. */
export function FloatingControls({ children }: FloatingControlsProps) {
  const T = useTheme();
  const bottom = useBottomInset(SPACE.md);
  const controls = React.Children.toArray(children);
  const line = { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: T.border };
  return (
    <GlassSurface
      radius={perPlatform(TOUCH) / 2}
      interactive
      elevation="raised"
      style={[styles.controls, { bottom }]}
    >
      <SurfaceLevelContext.Provider value="raised">
        {controls.map((control, index) => (
          <View key={index} style={index > 0 ? line : null}>
            {control}
          </View>
        ))}
      </SurfaceLevelContext.Provider>
    </GlassSurface>
  );
}

const styles = StyleSheet.create({
  controls: { position: "absolute", right: GUTTER },
});
