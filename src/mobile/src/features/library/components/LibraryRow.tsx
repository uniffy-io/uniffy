import React from "react";
import { StyleSheet } from "react-native";
import { BookmarkSimple, LinkBreak } from "phosphor-react-native";
import { IconButton } from "@shared/components/IconButton";
import { IconTile } from "@shared/components/IconTile";
import { ListRow } from "@shared/components/ListRow";
import { CONTENT_ICONS } from "@shared/lib/contentIcons";
import type { UrnType } from "@shared/lib/contentTypes";
import { openRoute } from "@shared/navigation/openRoute";
import { SPACE } from "@theme/tokens";

const UNAVAILABLE_TITLE = {
  deleted: "This item was deleted",
  unavailable: "You no longer have access",
};

/** One item of any type, saved or tagged. */
export function LibraryRow({
  type,
  title,
  subtitle,
  age,
  route,
  unavailable,
  onRemove,
}: {
  type: UrnType | null;
  title: string;
  subtitle: string;
  age: string;
  /** Null for an item this app has no screen for. */
  route: string | null;
  unavailable?: "deleted" | "unavailable";
  /** Takes the bookmark away. Tagged items have none. */
  onRemove?: () => void;
}) {
  const icon = unavailable || !type ? LinkBreak : CONTENT_ICONS[type];
  const removal = onRemove && { label: "Remove bookmark", onPress: onRemove };
  return (
    <ListRow
      leading={<IconTile icon={icon} />}
      title={unavailable ? UNAVAILABLE_TITLE[unavailable] : title}
      muted={!!unavailable}
      subtitle={subtitle}
      meta={age}
      onPress={route ? () => openRoute(route) : undefined}
      accessibilityRole="link"
      spokenActions={removal && [removal]}
      trailing={
        removal ? (
          <IconButton
            icon={BookmarkSimple}
            iconSize={22}
            tone="secondary"
            active={!unavailable}
            label={unavailable ? removal.label : `${removal.label} of ${title}`}
            onPress={removal.onPress}
            style={styles.bookmark}
          />
        ) : undefined
      }
    />
  );
}

const styles = StyleSheet.create({
  bookmark: { marginRight: -SPACE.md, marginVertical: -SPACE.sm },
});
