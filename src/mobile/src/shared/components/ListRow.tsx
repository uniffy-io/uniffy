import React from "react";
import { StyleSheet, View, useWindowDimensions } from "react-native";
import { CaretRight, Check } from "phosphor-react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import type { TextTone } from "@shared/components/AppText";
import { CountBadge } from "@shared/components/CountBadge";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { IconButton } from "@shared/components/IconButton";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { spokenActionProps } from "@shared/lib/spokenActions";
import type { SpokenAction } from "@shared/lib/spokenActions";
import { isIOS, perPlatform } from "@theme/platform";
import { GUTTER, SPACE } from "@theme/tokens";

const MIN_HEIGHT = {
  compact: 48,
  one: perPlatform({ ios: 52, android: 56 }),
  two: perPlatform({ ios: 64, android: 72 }),
};
const ICON_SIZE = perPlatform({ ios: 22, android: 24 });
const UNREAD_DOT = 10;
// From here one line cuts most titles.
const LARGE_FONT_SCALE = 1.5;
// Letters of a label and its value that fit on one line. A longer pair stands on two lines, so
// neither of them is cut.
const FITS_BESIDE = 34;

export type ListRowProps = {
  title: string;
  subtitle?: string;
  /** Short fact at the end of the title line, such as a time. */
  meta?: string;
  metaTone?: TextTone;
  /** Current choice of a setting or field, at the end of the row. A long one goes below the title. */
  value?: string;
  /** An `Avatar`, an `IconTile` or a glyph. */
  leading?: React.ReactNode;
  /** A bare icon in the leading slot. */
  icon?: PhosphorIcon;
  /** Width around the icon, to line the text up with rows that have an avatar or a tile. */
  iconSlot?: number;
  /** `top` for rows of three lines and more, where the avatar belongs to the first one. */
  leadingAlign?: "center" | "top";
  /** A pill or a small icon right behind the title. */
  titleAccessory?: React.ReactNode;
  trailing?: React.ReactNode;
  /** Under the text, for example a progress bar. */
  children?: React.ReactNode;
  unread?: boolean;
  /** Count at the end of the last text line. `unread` alone draws a dot there. */
  badge?: number;
  badgeTone?: "alert" | "accent" | "neutral";
  selected?: boolean;
  destructive?: boolean;
  /** For a choice like "None". */
  muted?: boolean;
  disabled?: boolean;
  /** iOS only. Material rows do not announce that they open something. */
  chevron?: boolean;
  onPress?: () => void;
  onLongPress?: () => void;
  /** Adds a button with three dots that opens the actions of this row. */
  onMore?: () => void;
  /**
   * What the buttons in `trailing` do. VoiceOver treats a row with `onPress` as one element and
   * cannot reach a button inside it, so it offers these as actions of the row.
   */
  spokenActions?: SpokenAction[];
  /** `compact` is for a long list of short names, where more of them on screen help to find one. */
  density?: "compact" | "one" | "two";
  titleLines?: number;
  subtitleLines?: number;
  separator?: boolean;
  /** State of a row with the role `switch`, `checkbox` or `radio`. */
  checked?: boolean;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  accessibilityRole?: "button" | "link" | "radio" | "checkbox" | "switch" | "menuitem";
  testID?: string;
};

export function ListRow({
  title,
  subtitle,
  meta,
  metaTone = "secondary",
  value,
  leading,
  icon: Icon,
  iconSlot,
  leadingAlign = "center",
  titleAccessory,
  trailing,
  children,
  unread = false,
  badge = 0,
  badgeTone = "accent",
  selected,
  destructive = false,
  muted = false,
  disabled = false,
  chevron = false,
  onPress,
  onLongPress,
  onMore,
  spokenActions = [],
  density,
  titleLines,
  subtitleLines,
  separator = true,
  checked,
  accessibilityLabel,
  accessibilityHint,
  accessibilityRole = "button",
  testID,
}: ListRowProps) {
  const T = useTheme();
  const { fontScale } = useWindowDimensions();
  const largeText = fontScale >= LARGE_FONT_SCALE;
  const lines = largeText ? 2 : 1;
  const valueBeside =
    !!value && !largeText && (!!subtitle || title.length + value.length <= FITS_BESIDE);
  const valueBelow = valueBeside ? undefined : value;
  const second = [subtitle, valueBelow].filter(Boolean).join(", ");
  const secondLines = subtitleLines ?? (valueBelow ? 2 : lines);
  const minHeight = MIN_HEIGHT[density ?? (second ? "two" : "one")];

  const titleInk = disabled ? T.textFaint : destructive ? T.red : muted ? T.textDim : T.text;
  const mark =
    badge > 0 ? (
      <CountBadge count={badge} tone={badgeTone} />
    ) : unread ? (
      <View style={[styles.dot, { backgroundColor: T.accent }]} />
    ) : null;

  const spoken = [
    unread && badge === 0 ? "Unread" : null,
    title,
    subtitle,
    value,
    meta,
    badge > 0 ? `${badge} unread` : null,
  ]
    .filter(Boolean)
    .join(", ");
  const moreLabel = `More options for ${title}`;
  const actions: SpokenAction[] = onMore
    ? [...spokenActions, { label: moreLabel, onPress: onMore }]
    : spokenActions;

  const body = (
    <>
      {leading || Icon ? (
        <View
          style={[
            styles.leading,
            leadingAlign === "top" && styles.leadingTop,
            { width: leading ? undefined : iconSlot },
          ]}
        >
          {leading ??
            (Icon ? (
              <Icon
                size={ICON_SIZE}
                color={destructive && !disabled ? T.red : disabled ? T.textFaint : T.textDim}
              />
            ) : null)}
        </View>
      ) : null}
      <View
        style={[
          styles.content,
          separator && { borderBottomColor: T.border, borderBottomWidth: StyleSheet.hairlineWidth },
        ]}
      >
        <View style={styles.text}>
          <View style={styles.line}>
            <AppText
              variant={unread ? "headline" : "body"}
              numberOfLines={titleLines ?? lines}
              style={[
                titleAccessory || valueBeside ? styles.titleBeside : styles.title,
                { color: titleInk },
              ]}
            >
              {title}
            </AppText>
            {titleAccessory ? <View style={styles.accessory}>{titleAccessory}</View> : null}
            {meta ? (
              <AppText variant="footnote" tone={metaTone} numberOfLines={1} style={styles.meta}>
                {meta}
              </AppText>
            ) : null}
            {second ? null : mark}
          </View>
          {second ? (
            <View style={styles.line}>
              <AppText
                variant="subhead"
                tone={disabled ? "faint" : "secondary"}
                numberOfLines={secondLines}
                style={styles.title}
              >
                {second}
              </AppText>
              {mark}
            </View>
          ) : null}
          {children}
        </View>
        {valueBeside ? (
          <AppText tone={disabled ? "faint" : "secondary"} numberOfLines={1} style={styles.value}>
            {value}
          </AppText>
        ) : null}
        {trailing ? <View style={styles.trailing}>{trailing}</View> : null}
        {selected ? <Check size={22} color={T.accentText} weight="bold" /> : null}
        {onMore ? (
          <IconButton
            icon={HEADER_ICONS.more.Icon}
            label={moreLabel}
            tone="secondary"
            onPress={onMore}
            disabled={disabled}
            style={styles.more}
          />
        ) : null}
        {chevron && isIOS ? <CaretRight size={16} color={T.textFaint} weight="bold" /> : null}
      </View>
    </>
  );

  if (!onPress && !onLongPress) {
    return (
      <View style={[styles.row, { minHeight }]} testID={testID}>
        {body}
      </View>
    );
  }

  return (
    <Touch
      feedback="highlight"
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={disabled}
      accessibilityRole={accessibilityRole}
      accessibilityLabel={accessibilityLabel ?? spoken}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ selected, disabled, checked }}
      {...spokenActionProps(actions)}
      testID={testID}
      style={[styles.row, { minHeight }]}
    >
      {body}
    </Touch>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", paddingLeft: GUTTER },
  leading: { alignItems: "center", justifyContent: "center", marginRight: SPACE.md },
  leadingTop: { justifyContent: "flex-start", paddingTop: SPACE.sm + SPACE.xxs },
  content: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.sm,
    paddingVertical: SPACE.sm,
    paddingRight: GUTTER,
  },
  text: { flex: 1, minWidth: 0, gap: 1 },
  line: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
  title: { flex: 1 },
  titleBeside: { flexShrink: 1 },
  accessory: { flexGrow: 1, flexDirection: "row", alignItems: "center" },
  meta: { flexShrink: 0 },
  value: { flexShrink: 0, maxWidth: "65%", textAlign: "right" },
  trailing: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
  dot: { width: UNREAD_DOT, height: UNREAD_DOT, borderRadius: UNREAD_DOT / 2 },
  // Lines the dots up with the margin. The target reaches to the edge of the screen.
  more: { marginRight: -SPACE.md, marginVertical: -SPACE.sm },
});
