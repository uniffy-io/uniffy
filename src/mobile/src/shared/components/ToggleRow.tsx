import React from "react";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { ListRow } from "@shared/components/ListRow";
import { Toggle } from "@shared/components/Toggle";

/** One switch line of a `ListGroup`: a label over a short explanation. */
export function ToggleRow({
  label,
  sub,
  value,
  onValueChange,
  icon,
  disabled = false,
}: {
  label: string;
  sub?: string;
  value: boolean;
  onValueChange: (v: boolean) => void;
  icon?: PhosphorIcon;
  disabled?: boolean;
}) {
  return (
    <ListRow
      title={label}
      titleLines={3}
      subtitle={sub}
      subtitleLines={4}
      icon={icon}
      disabled={disabled}
      onPress={() => onValueChange(!value)}
      accessibilityRole="switch"
      checked={value}
      trailing={
        <Toggle
          value={value}
          onValueChange={onValueChange}
          disabled={disabled}
          // The row is the switch for a screen reader.
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        />
      }
    />
  );
}
