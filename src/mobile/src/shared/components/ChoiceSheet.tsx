import React from "react";

import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { BottomSheet } from "@shared/components/BottomSheet";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetRow } from "@shared/components/SheetRow";
import { SheetScroll } from "@shared/components/SheetScroll";

export type Choice<Value extends string> = {
  value: Value;
  label: string;
  subtitle?: string;
  icon?: PhosphorIcon;
  /** In place of the icon, such as a glyph or a `ColorDot`. */
  leading?: React.ReactNode;
  trailing?: React.ReactNode;
  /** For a choice like "None". */
  muted?: boolean;
};

/** One choice out of a short list. It acts and closes at once. */
export function ChoiceSheet<Value extends string>({
  visible,
  onClose,
  title,
  subtitle,
  choices,
  value,
  onSelect,
}: {
  visible: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  choices: readonly Choice<Value>[];
  /** Nothing is checked without it. */
  value: Value | undefined;
  onSelect: (value: Value) => void;
}) {
  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader title={title} subtitle={subtitle} />
      <SheetScroll>
        {choices.map(({ value: choice, label, ...row }) => (
          <SheetRow
            key={choice}
            {...row}
            title={label}
            selected={choice === value}
            onPress={() => {
              onSelect(choice);
              onClose();
            }}
          />
        ))}
      </SheetScroll>
    </BottomSheet>
  );
}
