import React from "react";
import { StyleSheet, View } from "react-native";
import { AppText } from "@shared/components/AppText";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { IconButton } from "@shared/components/IconButton";
import { SelectMark } from "@shared/components/SelectMark";
import { SurfaceLevelContext } from "@shared/components/surfaceLevel";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { perPlatform } from "@theme/platform";
import { RADIUS, SPACE, TOUCH } from "@theme/tokens";

const TARGET = perPlatform(TOUCH);
const DOTS = 20;
const PADDING = SPACE.md + SPACE.xxs;

type ItemCardProps = {
  title: string;
  subtitle?: string;
  /** An `IconTile`, above the text. */
  mark?: React.ReactNode;
  /** A picture over the whole width, in place of the mark. */
  cover?: React.ReactNode;
  width?: number;
  /** Undefined while nothing is being selected. */
  selected?: boolean;
  /** Something is dragged over the card and would land in it. */
  highlighted?: boolean;
  onPress: () => void;
  onLongPress?: () => void;
  onMore: () => void;
};

/** A note, a file or a folder in a grid of two columns. */
export function ItemCard({
  title,
  subtitle,
  mark,
  cover,
  width,
  selected,
  highlighted = false,
  onPress,
  onLongPress,
  onMore,
}: ItemCardProps) {
  const T = useTheme();
  const selecting = selected !== undefined;
  const moreLabel = `More options for ${title}`;
  const corner = selecting ? (
    <SelectMark selected={selected} />
  ) : (
    <IconButton
      icon={HEADER_ICONS.more.Icon}
      iconSize={DOTS}
      label={moreLabel}
      tone="secondary"
      onPress={onMore}
      style={styles.more}
    />
  );
  return (
    <Touch
      onPress={onPress}
      onLongPress={onLongPress}
      accessibilityRole={selecting ? "checkbox" : "button"}
      accessibilityLabel={[title, subtitle].filter(Boolean).join(", ")}
      accessibilityState={selecting ? { checked: selected } : undefined}
      accessibilityActions={selecting ? undefined : [{ name: "more", label: moreLabel }]}
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === "more") onMore();
      }}
      style={[
        styles.card,
        width === undefined ? styles.fill : { width },
        { backgroundColor: selected || highlighted ? T.accentSoft : T.surface },
      ]}
    >
      <SurfaceLevelContext.Provider value="card">
        {cover ? (
          <View style={styles.cover}>{cover}</View>
        ) : (
          <View style={styles.top}>
            {mark}
            {corner}
          </View>
        )}
        <View style={[styles.info, !cover && styles.infoBelow]}>
          <View style={styles.text}>
            <AppText variant="subhead" weight="semibold" numberOfLines={2}>
              {title}
            </AppText>
            {subtitle ? (
              <AppText variant="footnote" tone="secondary" numberOfLines={1}>
                {subtitle}
              </AppText>
            ) : null}
          </View>
          {cover ? corner : null}
        </View>
      </SurfaceLevelContext.Provider>
    </Touch>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: RADIUS.card.android, borderCurve: "continuous", overflow: "hidden" },
  fill: { flex: 1 },
  cover: { aspectRatio: 4 / 3 },
  top: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingTop: PADDING,
    paddingHorizontal: PADDING,
  },
  info: {
    flexGrow: 1,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: SPACE.sm,
    padding: PADDING,
  },
  infoBelow: { paddingTop: SPACE.md },
  text: { flex: 1, minWidth: 0, gap: SPACE.xxs },
  // The dots line up with the padding, their target reaches into the corner.
  more: { margin: -(TARGET - DOTS) / 2 },
});
