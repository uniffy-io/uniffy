import React from "react";
import { StyleSheet, View } from "react-native";
import { Buildings, Globe, Lock, Users } from "phosphor-react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { ListRow } from "@shared/components/ListRow";
import { SegmentedControl } from "@shared/components/SegmentedControl";
import {
  ACCESS_MODE_META,
  type AccessModeName,
  type RoleName,
} from "@shared/permissions/permissionSerializer";
import { GUTTER, SPACE } from "@theme/tokens";

const MODE_ICON: Record<AccessModeName, PhosphorIcon> = {
  OWNER_ONLY: Lock,
  EXPLICIT_MEMBERS: Users,
  OPEN_TO_ORG: Globe,
};

const EVERYONE_CAN: { value: RoleName | "DEFAULT"; label: string }[] = [
  { value: "VIEWER", label: "View" },
  { value: "COMMENTER", label: "Comment" },
  { value: "EDITOR", label: "Edit" },
];

const DEFAULT_MEANS: Record<AccessModeName, string> = {
  OWNER_ONLY: "Now nobody else can open it",
  EXPLICIT_MEMBERS: "Now only people and groups that were added",
  OPEN_TO_ORG: "Now all members can open it",
};

/** Who can open an item beside the people named in it. */
export function ShareAccess({
  mode,
  followsDefault,
  baselineRole,
  isOwner,
  manage,
  hiddenModes,
  onSelectMode,
  onSelectBaseline,
}: {
  mode: AccessModeName;
  /** The item has no mode of its own, so it changes with the default of the organization. */
  followsDefault: boolean;
  baselineRole: RoleName | null;
  isOwner: boolean;
  manage: boolean;
  hiddenModes?: readonly AccessModeName[];
  onSelectMode: (mode: AccessModeName) => void;
  onSelectBaseline: (role: RoleName) => void;
}) {
  const chosen = followsDefault ? null : mode;
  const options = ACCESS_MODE_META.filter((option) =>
    manage ? option.key === chosen || !hiddenModes?.includes(option.key) : option.key === chosen,
  );
  return (
    <View accessibilityRole={manage ? "radiogroup" : undefined}>
      {followsDefault ? (
        <ListRow
          icon={Buildings}
          iconSlot={40}
          title="Organization default"
          subtitle={DEFAULT_MEANS[mode]}
          subtitleLines={2}
          separator={false}
          selected={manage}
          accessibilityRole="radio"
          checked
        />
      ) : null}
      {options.map((option) => (
        <ListRow
          key={option.key}
          icon={MODE_ICON[option.key]}
          iconSlot={40}
          title={option.key === "OWNER_ONLY" && !isOwner ? "Only the owner" : option.label}
          subtitle={option.description}
          subtitleLines={2}
          separator={false}
          selected={manage && option.key === chosen}
          onPress={manage ? () => onSelectMode(option.key) : undefined}
          accessibilityRole="radio"
          checked={option.key === chosen}
        />
      ))}
      {manage && chosen === "OPEN_TO_ORG" ? (
        <View style={styles.baseline}>
          <AppText variant="footnote" tone="secondary" weight="semibold">
            Everyone can
          </AppText>
          <SegmentedControl
            items={EVERYONE_CAN}
            value={baselineRole ?? "DEFAULT"}
            onChange={(value) => value !== "DEFAULT" && onSelectBaseline(value)}
            accessibilityLabel="Everyone can"
          />
          {baselineRole ? null : (
            <AppText variant="footnote" tone="secondary">
              Follows the organization default until you choose.
            </AppText>
          )}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  baseline: {
    gap: SPACE.sm,
    paddingHorizontal: GUTTER,
    paddingTop: SPACE.sm,
    paddingBottom: SPACE.md,
  },
});
