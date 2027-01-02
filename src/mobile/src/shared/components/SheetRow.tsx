import React from "react";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { ListRow } from "@shared/components/ListRow";

/**
 * One selectable line in a `BottomSheet` list: an optional leading slot, a
 * title over an optional subtitle, and a check when it is the current choice.
 */
export function SheetRow({
  leading,
  icon,
  title,
  subtitle,
  muted,
  selected,
  trailing,
  disabled,
  destructive,
  accessibilityHint,
  onPress,
}: {
  leading?: React.ReactNode;
  icon?: PhosphorIcon;
  title: string;
  subtitle?: string;
  /** For placeholder choices like "None" or "Backlog". */
  muted?: boolean;
  selected?: boolean;
  /** Sits between the label and the check - a status pill, a count. */
  trailing?: React.ReactNode;
  disabled?: boolean;
  destructive?: boolean;
  accessibilityHint?: string;
  onPress: () => void;
}) {
  return (
    <ListRow
      leading={leading}
      icon={icon}
      title={title}
      subtitle={subtitle || undefined}
      muted={muted}
      selected={selected}
      trailing={trailing}
      disabled={disabled}
      destructive={destructive}
      accessibilityHint={accessibilityHint}
      onPress={onPress}
      separator={false}
    />
  );
}
