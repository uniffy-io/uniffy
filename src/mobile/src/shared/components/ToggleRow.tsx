import React from "react";
import { Platform, Switch } from "react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { ListRow } from "@shared/components/ListRow";
import { useTheme } from "@shared/hooks/useTheme";
import { isIOS } from "@theme/platform";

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
  const T = useTheme();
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
        <Switch
          value={value}
          onValueChange={onValueChange}
          disabled={disabled}
          trackColor={{ true: T.accent, false: T.surfaceHigh }}
          thumbColor={isIOS ? undefined : value ? T.onAccent : T.outline}
          ios_backgroundColor={T.surfaceHigh}
          // The row is the switch for a screen reader.
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          // The web would toggle twice, once for the switch and once for the row around it.
          {...(Platform.OS === "web"
            ? { activeThumbColor: T.onAccent, pointerEvents: "none" as const }
            : null)}
        />
      }
    />
  );
}
