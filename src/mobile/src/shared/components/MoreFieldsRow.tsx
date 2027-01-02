import React from "react";
import { CaretDown, CaretUp } from "phosphor-react-native";
import { ListRow } from "@shared/components/ListRow";
import { useTheme } from "@shared/hooks/useTheme";

/** Last row of a group whose seldom used fields are folded away. */
export function MoreFieldsRow({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const T = useTheme();
  const Caret = open ? CaretUp : CaretDown;
  return (
    <ListRow
      title={open ? "Fewer fields" : "More fields"}
      muted
      trailing={<Caret key={open ? "up" : "down"} size={18} color={T.textDim} />}
      onPress={onToggle}
    />
  );
}
