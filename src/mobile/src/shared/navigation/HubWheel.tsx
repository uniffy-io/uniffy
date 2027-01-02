import React from "react";
import { Platform, StyleSheet, View, useWindowDimensions } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import Animated, { Extrapolation, interpolate, useAnimatedStyle } from "react-native-reanimated";
import { AppText } from "@shared/components/AppText";
import { CountBadge } from "@shared/components/CountBadge";
import { GlassSurface } from "@shared/components/GlassSurface";
import { SurfaceLevelContext } from "@shared/components/surfaceLevel";
import { useTheme } from "@shared/hooks/useTheme";
import { HUB_DOMAINS } from "@shared/navigation/domains";
import type { HubDomain } from "@shared/navigation/domains";
import { CELL_SIZE, LENS_SIZE, onRim } from "@shared/navigation/hubGeometry";
import type { Dial } from "@shared/navigation/hubGeometry";
import type { Hub } from "@shared/navigation/useHub";
import { withAlpha } from "@theme/colorUtils";
import { perPlatform } from "@theme/platform";
import { SPACE } from "@theme/tokens";

const ICON_SIZE = 28;
const LENS_ICON_SIZE = 30;
const LABEL_LINE = 15;
const LABEL_GAP = 3;
// The label below an icon pushes it up. In the lens it has no label and sits in the middle.
const ICON_LIFT = (LABEL_GAP + LABEL_LINE) / 2;
/** Distance between two names under the lens. */
const NAME_STEP = 96;
const NAME_WIDTH = 220;
const SCRIM = {
  dark: perPlatform({ ios: 0.28, android: 0.32 }),
  light: perPlatform({ ios: 0.16, android: 0.32 }),
};

type HubWheelProps = {
  hub: Hub;
  dial: Dial;
  /** Domain on screen, or -1 on Home. */
  current: number;
  badges: Partial<Record<HubDomain["key"], number>>;
};

/** The dial that rises from behind the bar. Icons travel on its rim, through a lens that stays. */
export function HubWheel({ hub, dial, current, badges }: HubWheelProps) {
  const T = useTheme();
  const { width } = useWindowDimensions();
  const { rise, pull, scrim, stage } = hub;
  const isOpen = hub.phase === "open";

  const scrimStyle = useAnimatedStyle(() => ({ opacity: scrim.get() }));
  const dialStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: (1 - rise.get()) * dial.top + Math.max(0, pull.get() - 12) * 0.4 }],
  }));

  const size = dial.edge * 2;
  const lensTop = dial.edge - dial.radius - LENS_SIZE / 2;
  const namePlace = { left: dial.edge - NAME_WIDTH / 2, top: lensTop + LENS_SIZE + SPACE.sm };

  return (
    // Always a native view, or the glass would move into a new one when touches are turned off.
    <View
      style={StyleSheet.absoluteFill}
      collapsable={false}
      pointerEvents={isOpen ? "auto" : "none"}
    >
      <Animated.View
        style={[
          StyleSheet.absoluteFill,
          { backgroundColor: withAlpha("#000000", T.isDark ? SCRIM.dark : SCRIM.light) },
          scrimStyle,
        ]}
      />
      <GestureDetector gesture={hub.overlayGesture}>
        <View
          style={styles.overlay}
          collapsable={false}
          testID="hub-wheel"
          onLayout={({ nativeEvent }) => {
            const { width: stageWidth, height } = nativeEvent.layout;
            stage.set({ width: stageWidth, height });
          }}
        >
          <Animated.View
            style={[
              styles.dial,
              { left: width / 2 - dial.edge, bottom: dial.lens - dial.radius - dial.edge },
              dialStyle,
            ]}
          >
            <GlassSurface
              radius={dial.edge}
              material="panel"
              elevation="raised"
              style={{ width: size, height: size }}
            >
              <SurfaceLevelContext.Provider value="card">
                {HUB_DOMAINS.map((domain, stop) => (
                  <RimItem
                    key={domain.key}
                    domain={domain}
                    stop={stop}
                    hub={hub}
                    dial={dial}
                    isCurrent={stop === current}
                    badge={badges[domain.key] ?? 0}
                  />
                ))}
                <View
                  pointerEvents="none"
                  style={[
                    styles.lens,
                    { left: dial.edge - LENS_SIZE / 2, top: lensTop },
                    { backgroundColor: hub.cancelling ? T.surfaceHigh : T.accent },
                  ]}
                >
                  {HUB_DOMAINS.map((domain, stop) => (
                    <LensIcon
                      key={domain.key}
                      domain={domain}
                      stop={stop}
                      hub={hub}
                      radius={dial.radius}
                    />
                  ))}
                </View>
                {HUB_DOMAINS.map((domain, stop) => (
                  <RimBadge
                    key={domain.key}
                    count={badges[domain.key] ?? 0}
                    stop={stop}
                    hub={hub}
                    dial={dial}
                  />
                ))}
                {hub.cancelling ? (
                  <View pointerEvents="none" style={[styles.name, namePlace]}>
                    <AppText variant="headline" tone="secondary" maxFontSizeMultiplier={1.2}>
                      Let go to cancel
                    </AppText>
                  </View>
                ) : (
                  HUB_DOMAINS.map((domain, stop) => (
                    <DomainName
                      key={domain.key}
                      label={domain.label}
                      note={noteFor(hub, badges[domain.key] ?? 0, stop === current)}
                      stop={stop}
                      hub={hub}
                      style={namePlace}
                    />
                  ))
                )}
              </SurfaceLevelContext.Provider>
            </GlassSurface>
          </Animated.View>
        </View>
      </GestureDetector>
    </View>
  );
}

function noteFor(hub: Hub, unread: number, isCurrent: boolean): string | undefined {
  if (hub.showHint) return "Drag to turn. Let go to open.";
  if (unread > 0) return `${unread} unread`;
  return isCurrent ? "You are here" : undefined;
}

type StopProps = { stop: number; hub: Hub };

function RimItem({
  domain,
  stop,
  hub,
  dial,
  isCurrent,
  badge,
}: StopProps & { domain: HubDomain; dial: Dial; isCurrent: boolean; badge: number }) {
  const T = useTheme();
  const { turn, rise } = hub;
  const { radius } = dial;
  const cell = useAnimatedStyle(() => {
    const steps = stop - turn.get();
    const { x, y } = onRim(steps * rise.get(), radius);
    return {
      // Further out an icon would leave the screen or meet the bar.
      opacity: interpolate(Math.abs(steps), [2.1, 2.6], [1, 0], Extrapolation.CLAMP),
      transform: [{ translateX: x }, { translateY: y }],
    };
  });
  const icon = useAnimatedStyle(() => ({
    transform: [{ translateY: iconLift(stop - turn.get()) }],
  }));
  const label = useAnimatedStyle(() => ({
    opacity:
      interpolate(Math.abs(stop - turn.get()), [0.55, 1], [0, 1], Extrapolation.CLAMP) *
      inPlace(rise.get()),
  }));

  return (
    <Animated.View
      style={[
        styles.cell,
        { left: dial.edge - CELL_SIZE / 2, top: dial.edge - radius - CELL_SIZE / 2 },
        cell,
      ]}
    >
      <View
        accessible
        accessibilityRole="button"
        accessibilityLabel={badge > 0 ? `${domain.label}, ${badge} unread` : domain.label}
        accessibilityState={{ selected: isCurrent }}
        accessibilityActions={[{ name: "activate" }]}
        onAccessibilityAction={() => hub.select(stop)}
        testID={`hub-item-${domain.key}`}
        style={styles.cellTouch}
      >
        <Animated.View style={icon}>
          <domain.Icon size={ICON_SIZE} color={T.text} />
        </Animated.View>
        <Animated.View style={[styles.cellLabel, label]}>
          <AppText variant="caption" weight="semibold" tone="secondary" maxFontSizeMultiplier={1.2}>
            {domain.label}
          </AppText>
          <View
            style={[
              styles.currentDot,
              { backgroundColor: isCurrent ? T.accentText : "transparent" },
            ]}
          />
        </Animated.View>
      </View>
    </Animated.View>
  );
}

/** The icon again in the color of the lens, seen only through it. */
function LensIcon({
  domain,
  stop,
  hub,
  radius,
}: StopProps & { domain: HubDomain; radius: number }) {
  const T = useTheme();
  const { turn, rise } = hub;
  const style = useAnimatedStyle(() => {
    const steps = stop - turn.get();
    const { x, y } = onRim(steps * rise.get(), radius);
    return { transform: [{ translateX: x }, { translateY: y + iconLift(steps) }] };
  });
  return (
    <Animated.View style={[styles.lensIcon, style]}>
      <domain.Icon
        size={LENS_ICON_SIZE}
        color={hub.cancelling ? T.text : T.onAccent}
        weight="fill"
      />
    </Animated.View>
  );
}

/** Above the lens, since a count stays readable when its icon is under it. */
function RimBadge({ count, stop, hub, dial }: StopProps & { count: number; dial: Dial }) {
  const { turn, rise } = hub;
  const { radius } = dial;
  const style = useAnimatedStyle(() => {
    const steps = stop - turn.get();
    const { x, y } = onRim(steps * rise.get(), radius);
    const inLens = interpolate(Math.abs(steps), [0, 0.6], [1, 0], Extrapolation.CLAMP);
    return {
      opacity: interpolate(Math.abs(steps), [2.1, 2.6], [1, 0], Extrapolation.CLAMP),
      transform: [{ translateX: x + 14 + inLens * 9 }, { translateY: y - 22 - inLens * 2 }],
    };
  });
  if (count <= 0) return null;
  return (
    <Animated.View
      pointerEvents="none"
      style={[styles.badge, { left: dial.edge, top: dial.edge - radius - 9 }, style]}
    >
      <CountBadge count={count} />
    </Animated.View>
  );
}

/** Slides under the lens together with its icon, so the name follows the finger as well. */
function DomainName({
  label,
  note,
  stop,
  hub,
  style,
}: StopProps & {
  label: string;
  note?: string;
  style: { left: number; top: number };
}) {
  const { turn, rise } = hub;
  const motion = useAnimatedStyle(() => {
    const steps = stop - turn.get();
    return {
      opacity:
        interpolate(Math.abs(steps), [0, 0.55], [1, 0], Extrapolation.CLAMP) * inPlace(rise.get()),
      transform: [{ translateX: steps * NAME_STEP }],
    };
  });
  return (
    <Animated.View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.name, style, motion]}
    >
      <AppText variant="title2" numberOfLines={1} maxFontSizeMultiplier={1.2}>
        {label}
      </AppText>
      {note ? (
        <AppText variant="footnote" tone="secondary" numberOfLines={1} maxFontSizeMultiplier={1.2}>
          {note}
        </AppText>
      ) : null}
    </Animated.View>
  );
}

/** Text waits until its icon has left the others, or all labels start on one spot. */
function inPlace(rise: number): number {
  "worklet";
  return interpolate(rise, [0.6, 1], [0, 1], Extrapolation.CLAMP);
}

function iconLift(steps: number): number {
  "worklet";
  return -ICON_LIFT * interpolate(Math.abs(steps), [0.2, 0.8], [0, 1], Extrapolation.CLAMP);
}

const styles = StyleSheet.create({
  // The dial is wider than the screen. A browser would scroll to the rest of it, a phone would not,
  // and there nothing above glass should clip.
  overlay: { flex: 1, overflow: Platform.OS === "web" ? "hidden" : "visible" },
  dial: { position: "absolute" },
  cell: { position: "absolute", width: CELL_SIZE, height: CELL_SIZE },
  cellTouch: { flex: 1, alignItems: "center", justifyContent: "center" },
  cellLabel: {
    position: "absolute",
    left: -SPACE.sm,
    right: -SPACE.sm,
    top: CELL_SIZE / 2 - ICON_LIFT + ICON_SIZE / 2 + LABEL_GAP,
    alignItems: "center",
  },
  currentDot: { width: 5, height: 5, borderRadius: 2.5, marginTop: 1 },
  lens: {
    position: "absolute",
    width: LENS_SIZE,
    height: LENS_SIZE,
    borderRadius: LENS_SIZE / 2,
    overflow: "hidden",
  },
  lensIcon: {
    position: "absolute",
    left: (LENS_SIZE - LENS_ICON_SIZE) / 2,
    top: (LENS_SIZE - LENS_ICON_SIZE) / 2,
  },
  badge: { position: "absolute" },
  name: { position: "absolute", width: NAME_WIDTH, alignItems: "center" },
});
