import React, { useContext } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { SlideInDown, SlideOutDown } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { X } from "phosphor-react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { Button } from "@shared/components/Button";
import { GlassSurface } from "@shared/components/GlassSurface";
import { IconButton } from "@shared/components/IconButton";
import { SurfaceLevelContext } from "@shared/components/surfaceLevel";
import { BarInsetContext, floatingGap, useHideBar } from "@shared/navigation/barInsets";
import { perPlatform } from "@theme/platform";
import { DURATION, SPACE } from "@theme/tokens";
import { CHROME_MAX_FONT_SCALE } from "@theme/typography";

const HEIGHT = perPlatform({ ios: 60, android: 64 });

type ActionBarAction = {
  key: string;
  label: string;
  onPress: () => void;
  /** With an icon the label is only spoken. Without one it is a text button. */
  icon?: PhosphorIcon;
  kind?: "default" | "primary" | "danger";
  disabled?: boolean;
  busy?: boolean;
  testID?: string;
};

type ActionBarProps = {
  /** What the actions apply to, for example "3 selected". */
  title: string;
  actions: ActionBarAction[];
  /** Stands in the place of the bottom bar, as for picked items. Without it, right above the bar. */
  replacesBar?: boolean;
  onClose?: () => void;
  closeLabel?: string;
  testID?: string;
};

function useGapBelow(replacesBar: boolean): number {
  const bar = useContext(BarInsetContext);
  const { bottom } = useSafeAreaInsets();
  return bar > 0 && !replacesBar ? bar + SPACE.sm : floatingGap(bottom);
}

/** Holds the content of a page that has an `ActionBar`, which ends above it while it is `shown`. */
export function BehindActionBar({
  shown,
  replacesBar = false,
  children,
}: {
  shown: boolean;
  replacesBar?: boolean;
  children: React.ReactNode;
}) {
  const bar = useContext(BarInsetContext);
  const covered = HEIGHT + useGapBelow(replacesBar);
  return (
    <BarInsetContext.Provider value={shown ? covered : bar}>{children}</BarInsetContext.Provider>
  );
}

/** Floats at the bottom while there is a selection or an unsaved change. Mount it only then. */
export function ActionBar({
  title,
  actions,
  replacesBar = false,
  onClose,
  closeLabel = "Cancel",
  testID,
}: ActionBarProps) {
  const bottom = useGapBelow(replacesBar);
  useHideBar(replacesBar);
  return (
    <Animated.View
      entering={SlideInDown.duration(DURATION.base)}
      exiting={SlideOutDown.duration(DURATION.base)}
      pointerEvents="box-none"
      style={[styles.dock, { bottom }]}
      testID={testID}
    >
      <GlassSurface radius={HEIGHT / 2} interactive style={styles.bar}>
        <SurfaceLevelContext.Provider value="raised">
          {onClose ? (
            <IconButton icon={X} label={closeLabel} onPress={onClose} />
          ) : (
            <View style={styles.lead} />
          )}
          <AppText
            variant="subhead"
            weight="semibold"
            numberOfLines={2}
            maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
            style={styles.title}
          >
            {title}
          </AppText>
          <View style={styles.actions}>
            {actions.map(({ key, icon, kind = "default", ...action }) =>
              icon ? (
                <IconButton
                  key={key}
                  icon={icon}
                  label={action.label}
                  onPress={action.onPress}
                  disabled={action.disabled || action.busy}
                  tone={kind === "danger" ? "danger" : "primary"}
                  testID={action.testID}
                />
              ) : (
                <Button
                  key={key}
                  {...action}
                  size="small"
                  kind={kind === "default" ? "plain" : kind}
                />
              ),
            )}
          </View>
        </SurfaceLevelContext.Provider>
      </GlassSurface>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  dock: { position: "absolute", left: SPACE.md, right: SPACE.md, alignItems: "center" },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "stretch",
    minHeight: HEIGHT,
    paddingLeft: SPACE.sm,
    paddingRight: SPACE.md,
  },
  lead: { width: SPACE.md },
  title: { flex: 1, minWidth: 0 },
  actions: { flexDirection: "row", alignItems: "center", gap: SPACE.xs, marginLeft: SPACE.sm },
});
