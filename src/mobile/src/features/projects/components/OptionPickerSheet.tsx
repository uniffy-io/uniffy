import React from "react";
import { Prohibit } from "phosphor-react-native";
import { ChoiceSheet } from "@shared/components/ChoiceSheet";
import { useTheme } from "@shared/hooks/useTheme";
import { PriorityGlyph } from "@features/projects/components/PriorityGlyph";
import { StatusGlyph } from "@features/projects/components/StatusGlyph";
import type { PlainSelectOption } from "@features/projects/projectsSerializer";

const GLYPH = 22;

/** Single-select over a project's status or priority options. */
export function OptionPickerSheet({
  visible,
  onClose,
  title,
  kind,
  options,
  selectedId,
  onSelect,
  allowNone = false,
}: {
  visible: boolean;
  onClose: () => void;
  title: string;
  kind: "status" | "priority";
  options: PlainSelectOption[];
  selectedId: string | undefined;
  onSelect: (optionId: string) => void;
  allowNone?: boolean;
}) {
  const T = useTheme();

  return (
    <ChoiceSheet
      visible={visible}
      onClose={onClose}
      title={title}
      choices={[
        ...(allowNone
          ? [
              {
                value: "",
                label: "None",
                muted: true,
                leading: <Prohibit size={GLYPH} color={T.textDim} />,
              },
            ]
          : []),
        ...options.map((option) => ({
          value: option.id,
          label: option.label,
          leading:
            kind === "status" ? (
              <StatusGlyph status={option} size={GLYPH} />
            ) : (
              <PriorityGlyph priority={option} size={GLYPH} />
            ),
        })),
      ]}
      value={selectedId ?? (allowNone ? "" : undefined)}
      onSelect={onSelect}
    />
  );
}
