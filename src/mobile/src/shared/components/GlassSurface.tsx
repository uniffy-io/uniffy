import React, { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import type { StyleProp, ViewProps, ViewStyle } from "react-native";
import { BlurView } from "expo-blur";
import { GlassView } from "expo-glass-effect";
import { useTheme } from "@shared/hooks/useTheme";
import { liquidGlass } from "@shared/lib/liquidGlass";
import { isIOS } from "@theme/platform";
import { floatingShadow } from "@theme/shadow";

// A hairline would leave a dark panel without an edge on a dark page.
const PANEL_EDGE = 1;

type GlassSurfaceProps = Omit<ViewProps, "style"> & {
  radius: number;
  /** The glass answers to a touch. For surfaces that are pressed or hold buttons. */
  interactive?: boolean;
  /** `floating` for bars and panels, `raised` for smaller controls. */
  elevation?: "raised" | "floating";
  /** `panel` for a large surface that carries content, one step quieter than a control. */
  material?: "control" | "panel";
  /** True while it lies on another glass, which already shows what is behind both. */
  onGlass?: boolean;
  /** Position, size and padding. The surface owns fill, edge and corners. */
  style?: StyleProp<ViewStyle>;
  children?: React.ReactNode;
};

/**
 * Container of controls that float over content: Liquid Glass on iOS 26, system blur before it, a
 * solid tonal surface on Android. Never fade it or a parent of it, glass is lost below full
 * opacity. Move it with a transform. One that comes to lie on another says so with `onGlass`.
 */
export function GlassSurface({
  radius,
  interactive = false,
  elevation = "floating",
  material = "control",
  onGlass = false,
  style,
  children,
  ...rest
}: GlassSurfaceProps) {
  const T = useTheme();
  const scheme = T.isDark ? "dark" : "light";
  const redrawing = useRedraw(scheme);
  const shape: ViewStyle = { borderRadius: radius, borderCurve: "continuous" };

  if (liquidGlass) {
    // The radius belongs on the glass itself. A clipping parent would cut off its bent edge.
    return (
      <GlassView
        {...rest}
        glassEffectStyle={{ style: onGlass || redrawing ? "none" : "regular", animate: !redrawing }}
        isInteractive={interactive}
        colorScheme={scheme}
        style={[style, shape]}
      >
        {children}
      </GlassView>
    );
  }

  const shadow = floatingShadow(elevation === "floating" ? 6 : 3);
  const isPanel = material === "panel";

  if (isIOS) {
    return (
      <View {...rest} style={[style, shape, shadow]}>
        <View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, shape, styles.blur, { borderColor: T.border }]}
        >
          <BlurView
            intensity={100}
            tint={blurTint(isPanel, T.isDark)}
            style={StyleSheet.absoluteFill}
          />
        </View>
        {children}
      </View>
    );
  }

  const fill: ViewStyle = isPanel
    ? { backgroundColor: T.surface, borderWidth: PANEL_EDGE, borderColor: T.border }
    : { backgroundColor: T.surfaceHover };
  return (
    <View {...rest} style={[style, shape, shadow, fill]}>
      {children}
    </View>
  );
}

/**
 * True for one frame after the theme changed. Glass has to be taken away and put back then, or iOS 26
 * can keep the old look: https://github.com/expo/expo/issues/56020
 */
function useRedraw(scheme: string): boolean {
  const [drawn, setDrawn] = useState(scheme);
  useEffect(() => {
    if (drawn === scheme) return;
    const frame = requestAnimationFrame(() => setDrawn(scheme));
    return () => cancelAnimationFrame(frame);
  }, [drawn, scheme]);
  return drawn !== scheme;
}

function blurTint(isPanel: boolean, isDark: boolean) {
  if (isPanel) return isDark ? "systemMaterialDark" : "systemMaterialLight";
  return isDark ? "systemThinMaterialDark" : "systemThinMaterialLight";
}

const styles = StyleSheet.create({
  blur: { overflow: "hidden", borderWidth: StyleSheet.hairlineWidth },
});
