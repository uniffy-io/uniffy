import React from "react";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { IconButton } from "@shared/components/IconButton";

/**
 * The last thing in a control row that can be narrowed down. It is always there, and filled with
 * the number of filters while some are on.
 */
export function FilterButton({
  count,
  label = "Filter",
  onPress,
}: {
  count: number;
  label?: string;
  onPress: () => void;
}) {
  return (
    <IconButton
      icon={HEADER_ICONS.filter.Icon}
      label={label}
      active={count > 0}
      badge={count}
      onPress={onPress}
    />
  );
}
