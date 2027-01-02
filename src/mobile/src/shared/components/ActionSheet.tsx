import React from "react";
import { StyleSheet, View } from "react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { BottomSheet, SheetDragArea, useCloseThen } from "@shared/components/BottomSheet";
import { SheetScroll } from "@shared/components/SheetScroll";
import { IconTile } from "@shared/components/IconTile";
import { ListRow } from "@shared/components/ListRow";
import type { HeaderIcon } from "@shared/components/screenHeaderTypes";
import { useTheme } from "@shared/hooks/useTheme";
import { GUTTER, SPACE } from "@theme/tokens";

const TILE_SIZE = 40;

export type ActionItem = {
  key?: string;
  /** One of `HEADER_ICONS`, so an action looks the same here and in a header menu. */
  icon: HeaderIcon | PhosphorIcon;
  label: string;
  sublabel?: string;
  /** Marks the current choice, or something that is switched on. */
  selected?: boolean;
  disabled?: boolean;
  /** The sheet closes first, so this may open another sheet or a dialog of the system. */
  onPress: () => void;
  /** Goes to the end of the sheet, in red. The action itself still asks for confirmation. */
  isDanger?: boolean;
  /**
   * Keeps the sheet up after the press. For actions that complete in place -
   * bookmarking, copying a link - where dismissing loses the list of things the
   * reader may still want to do to the same item.
   */
  keepOpen?: boolean;
  testID?: string;
};

type ActionSheetProps = {
  visible: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  subtitleLines?: number;
  icon?: PhosphorIcon;
  /** Replaces the icon, for example the avatar of a person. */
  leading?: React.ReactNode;
  /** Between the title and the actions, for example a row of reactions. */
  header?: React.ReactNode;
  actions: ActionItem[];
};

/** Everything one item can do, as rows. Menus of a whole screen sit in its header. */
export function ActionSheet({
  visible,
  onClose,
  title,
  subtitle,
  subtitleLines = 2,
  icon,
  leading,
  header,
  actions,
}: ActionSheetProps) {
  const T = useTheme();
  const regular = actions.filter((action) => !action.isDanger);
  const danger = actions.filter((action) => action.isDanger);

  const hasMark = !!icon || !!leading;

  const renderAction = (action: ActionItem) => (
    <ActionRow key={action.key ?? action.label} action={action} inset={hasMark} />
  );

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      {title || icon || leading ? (
        <SheetDragArea>
          <View style={styles.header}>
            {leading ?? (icon ? <IconTile icon={icon} size={TILE_SIZE} /> : null)}
            <View style={styles.titles}>
              <AppText variant="headline" numberOfLines={2} accessibilityRole="header">
                {title}
              </AppText>
              {subtitle ? (
                <AppText variant="subhead" tone="secondary" numberOfLines={subtitleLines}>
                  {subtitle}
                </AppText>
              ) : null}
            </View>
          </View>
        </SheetDragArea>
      ) : null}
      {header}
      <SheetScroll bounces={false}>
        {regular.map(renderAction)}
        {regular.length > 0 && danger.length > 0 ? (
          <View style={[styles.divider, { backgroundColor: T.border }]} />
        ) : null}
        {danger.map(renderAction)}
      </SheetScroll>
    </BottomSheet>
  );
}

/** `inset` lines the label up with the title, which stands after a tile. */
function ActionRow({ action, inset }: { action: ActionItem; inset: boolean }) {
  const closeThen = useCloseThen();
  return (
    <ListRow
      icon={"Icon" in action.icon ? action.icon.Icon : action.icon}
      iconSlot={inset ? TILE_SIZE : undefined}
      title={action.label}
      titleLines={2}
      subtitle={action.sublabel}
      subtitleLines={2}
      selected={action.selected}
      disabled={action.disabled}
      destructive={action.isDanger}
      separator={false}
      testID={action.testID}
      onPress={() => (action.keepOpen ? action.onPress() : closeThen(action.onPress))}
    />
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.md,
    paddingHorizontal: GUTTER,
    paddingTop: SPACE.xs,
    paddingBottom: SPACE.md,
  },
  titles: { flex: 1, minWidth: 0, gap: 1 },
  divider: {
    height: StyleSheet.hairlineWidth,
    marginHorizontal: GUTTER,
    marginVertical: SPACE.xs,
  },
});
