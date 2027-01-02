import React, { useCallback, useEffect, useMemo, useRef } from "react";
import { BackHandler, Image, Platform, StyleSheet, View, useWindowDimensions } from "react-native";
import { router, useFocusEffect } from "expo-router";
import type { BottomTabBarProps } from "expo-router/js-tabs";
import { CommonActions } from "expo-router/react-navigation";
import { GestureDetector } from "react-native-gesture-handler";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { At, House } from "phosphor-react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { CountBadge } from "@shared/components/CountBadge";
import { EdgeFade } from "@shared/components/EdgeFade";
import { GlassSurface } from "@shared/components/GlassSurface";
import { SurfaceLevelContext } from "@shared/components/surfaceLevel";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { useStoreValue } from "@shared/lib/valueStore";
import {
  BAR_HEIGHT,
  barBlockHeight,
  barHidden,
  floatingGap,
  wheelOpen,
} from "@shared/navigation/barInsets";
import { HUB_CENTER, HUB_DOMAINS } from "@shared/navigation/domains";
import type { HubDomain } from "@shared/navigation/domains";
import { dialFor } from "@shared/navigation/hubGeometry";
import { HubWheel } from "@shared/navigation/HubWheel";
import { openRoute } from "@shared/navigation/openRoute";
import { focusedRoute } from "@shared/navigation/routeState";
import type { RouteState } from "@shared/navigation/routeState";
import { useHub } from "@shared/navigation/useHub";
import { isIOS, perPlatform } from "@theme/platform";
import { DURATION, SPACE, SPRING, TOUCH } from "@theme/tokens";

const HOME = "(home)";
const CELL_WIDTH = 76;
const CELL_HEIGHT = perPlatform(TOUCH);
const CELL_RADIUS = CELL_HEIGHT / 2;
/** Around the cells, the same on all sides. */
const CELL_GAP = (BAR_HEIGHT - CELL_HEIGHT) / 2;
const ICON_SIZE = 26;
const LOGO_SIZE = 30;
/** Turn of the logo for one stop of the wheel. */
const LOGO_STEP_DEG = 8;

type HubBarProps = BottomTabBarProps & {
  /** Unread notifications, shown on Home. */
  unread: number;
  domainBadges: Partial<Record<HubDomain["key"], number>>;
};

/**
 * The bottom bar and the domain wheel behind it. It is the tab bar of the tabs layout, so it is
 * mounted once and every screen outside of the tabs covers it.
 */
export function HubBar({ state, navigation, insets, unread, domainBadges }: HubBarProps) {
  const { width } = useWindowDimensions();
  const block = barBlockHeight(insets.bottom);
  const dial = useMemo(() => dialFor(width, block), [width, block]);

  const routeName = state.routes[state.index].name;
  const domain = HUB_DOMAINS.findIndex(({ tab }) => tab === routeName);
  const isHome = routeName === HOME;

  // The default tab bar opens a tab the same way, and each tab keeps its place. On `tabPress` the
  // one that is open goes to its first screen, or to the top of that.
  const openTab = useCallback(
    (name: string) => {
      const route = state.routes.find((candidate) => candidate.name === name);
      if (!route) return;
      const event = navigation.emit({
        type: "tabPress",
        target: route.key,
        canPreventDefault: true,
      });
      if (route.name === state.routes[state.index].name || event.defaultPrevented) return;
      navigation.dispatch({
        ...CommonActions.navigate(route.name, route.params),
        target: state.key,
      });
    },
    [navigation, state],
  );

  const lastTwo = useRef<{ now?: string; before?: string }>({});
  useEffect(() => {
    if (domain < 0 || lastTwo.current.now === routeName) return;
    lastTwo.current = { now: routeName, before: lastTwo.current.now };
  }, [domain, routeName]);

  const hub = useHub({
    onSelect: useCallback((stop: number) => openTab(HUB_DOMAINS[stop].tab), [openTab]),
    onPrevious: useCallback(() => {
      const { now, before } = lastTwo.current;
      // From Home the last domain is the previous one.
      const target = isHome ? now : before;
      if (target) openTab(target);
    }, [isHome, openTab]),
    dial,
  });
  const { close, phase } = hub;

  useEffect(() => {
    if (phase !== "open" || Platform.OS === "web") return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      close();
      return true;
    });
    return () => subscription.remove();
  }, [close, phase]);
  // The tabs layout hides the page from the screen reader. Android has no modal views for that.
  useEffect(() => {
    wheelOpen.set(phase === "open");
    return () => wheelOpen.set(false);
  }, [phase]);
  // A link can open a page under the wheel or a screen over it. The wheel then goes.
  const page = focusedRoute(state.routes[state.index].state as RouteState | undefined)?.key;
  useEffect(() => close, [close, page]);
  useFocusEffect(useCallback(() => close, [close]));

  const hidden = useStoreValue(barHidden);
  const away = useSharedValue(hidden ? 1 : 0);
  useEffect(() => {
    away.set(withTiming(hidden ? 1 : 0, { duration: DURATION.base }));
  }, [away, hidden]);
  const dock = useAnimatedStyle(() => ({ transform: [{ translateY: away.get() * block }] }));
  // It would also lie over the `ActionBar` that stands in for the bar.
  const fade = useAnimatedStyle(() => ({ opacity: 1 - away.get() }));

  return (
    // Modal while the wheel is open, with the bar inside, since the logo closes it again. Always a
    // native view: glass that moves into another parent has to be drawn again.
    <View
      style={StyleSheet.absoluteFill}
      collapsable={false}
      pointerEvents="box-none"
      accessibilityViewIsModal={phase === "open"}
      onAccessibilityEscape={phase === "open" ? close : undefined}
    >
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, fade]}>
        <EdgeFade edge="bottom" height={block + SPACE.xxl} />
      </Animated.View>
      {phase === "closed" ? null : (
        <HubWheel hub={hub} dial={dial} current={domain} badges={domainBadges} />
      )}
      <Animated.View
        pointerEvents={hidden ? "none" : "box-none"}
        accessibilityElementsHidden={hidden}
        importantForAccessibility={hidden ? "no-hide-descendants" : "auto"}
        style={[styles.dock, { bottom: floatingGap(insets.bottom) }, dock]}
      >
        <GlassSurface
          radius={BAR_HEIGHT / 2}
          interactive
          onGlass={phase !== "closed"}
          style={styles.bar}
          testID="hub-bar"
        >
          <SurfaceLevelContext.Provider value="raised">
            <BarCell
              label="Search"
              icon={At}
              onPress={() => {
                close();
                router.navigate("/search");
              }}
              testID="bar-search"
            />
            <HubCell hub={hub} current={domain < 0 ? undefined : HUB_DOMAINS[domain].label} />
            <BarCell
              label="Home"
              icon={House}
              active={isHome}
              // The bell in the header of Home has the same number.
              badge={isHome ? 0 : unread}
              onPress={() => {
                close();
                if (isHome) openTab(HOME);
                else openRoute("/");
              }}
              testID="bar-home"
            />
          </SurfaceLevelContext.Provider>
        </GlassSurface>
      </Animated.View>
    </View>
  );
}

function BarCell({
  label,
  icon: Icon,
  active = false,
  badge = 0,
  onPress,
  testID,
}: {
  /** Only for the screen reader. */
  label: string;
  icon: PhosphorIcon;
  active?: boolean;
  badge?: number;
  onPress: () => void;
  testID: string;
}) {
  const T = useTheme();
  const scale = useSharedValue(1);
  const pressed = useAnimatedStyle(() => ({ transform: [{ scale: scale.get() }] }));
  return (
    <Touch
      // Interactive glass answers to the touch itself, and fading a child of it is all iOS needs.
      feedback={isIOS ? "none" : "highlight"}
      onPress={onPress}
      onPressIn={() => scale.set(withTiming(0.94, { duration: DURATION.fast }))}
      onPressOut={() => scale.set(withSpring(1, SPRING.snap))}
      accessibilityRole="tab"
      accessibilityLabel={badge > 0 ? `${label}, ${badge} unread` : label}
      accessibilityState={{ selected: active }}
      testID={testID}
      style={styles.cell}
    >
      <CellPlatter active={active} />
      <Animated.View style={[styles.cell, pressed]}>
        {/* A new element per weight: react-native-svg paints a path black when it is swapped. */}
        <Icon
          key={active ? "fill" : "regular"}
          size={ICON_SIZE}
          color={active ? T.accentText : T.text}
          weight={active ? "fill" : "regular"}
        />
        <CountBadge count={badge} style={styles.badge} />
      </Animated.View>
    </Touch>
  );
}

function HubCell({
  hub,
  current,
}: {
  hub: ReturnType<typeof useHub>;
  /** Name of the domain on screen, if it is one. */
  current?: string;
}) {
  const { press, sway, turn, rise, spin } = hub;
  const logo = useAnimatedStyle(() => ({
    transform: [
      { translateX: sway.get() },
      { rotate: `${(HUB_CENTER - turn.get()) * LOGO_STEP_DEG * rise.get() + spin.get()}deg` },
      { scale: press.get() },
    ],
  }));
  return (
    <GestureDetector gesture={hub.logoGesture}>
      <View
        accessible
        accessibilityRole="button"
        // Android drops the whole label when an `accessibilityValue` goes away.
        accessibilityLabel={current ? `Switch domain, ${current}` : "Switch domain"}
        accessibilityState={{ expanded: hub.phase === "open" }}
        accessibilityActions={[
          { name: "activate", label: "Open the domain wheel" },
          { name: "previous", label: "Previous domain" },
        ]}
        onAccessibilityAction={({ nativeEvent }) => {
          if (nativeEvent.actionName === "activate") hub.toggle();
          if (nativeEvent.actionName === "previous") hub.previous();
        }}
        testID="hub-logo"
        style={styles.cell}
      >
        <CellPlatter active={current !== undefined} />
        <Animated.View style={logo}>
          <Image
            source={require("../../../assets/images/uniffy-logo.png")}
            fadeDuration={0}
            style={styles.logo}
            resizeMode="contain"
          />
        </Animated.View>
      </View>
    </GestureDetector>
  );
}

/** Marks the open tab. The logo has no filled form, so this is its only mark. */
function CellPlatter({ active }: { active: boolean }) {
  const T = useTheme();
  if (!active) return null;
  return <View pointerEvents="none" style={[styles.platter, { backgroundColor: T.accentSoft }]} />;
}

const styles = StyleSheet.create({
  dock: { position: "absolute", left: 0, right: 0, alignItems: "center" },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    height: BAR_HEIGHT,
    paddingHorizontal: CELL_GAP,
  },
  cell: {
    width: CELL_WIDTH,
    height: CELL_HEIGHT,
    borderRadius: CELL_RADIUS,
    alignItems: "center",
    justifyContent: "center",
  },
  platter: { ...StyleSheet.absoluteFill, borderRadius: CELL_RADIUS },
  logo: { width: LOGO_SIZE, height: LOGO_SIZE },
  // Against the cell and not the icon, which is too narrow for a long count.
  badge: {
    position: "absolute",
    top: (CELL_HEIGHT - ICON_SIZE) / 2 - 6,
    left: CELL_WIDTH / 2 + 1,
  },
});
