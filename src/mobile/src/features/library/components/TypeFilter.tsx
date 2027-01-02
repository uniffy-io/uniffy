import React from "react";

import { BottomSheet } from "@shared/components/BottomSheet";
import { Chip } from "@shared/components/Chip";
import { NoMatches } from "@shared/components/NoMatches";
import { SectionHeader } from "@shared/components/SectionHeader";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetScroll } from "@shared/components/SheetScroll";
import { SheetSection } from "@shared/components/SheetSection";
import { CONTENT_ICONS } from "@shared/lib/contentIcons";
import type { UrnType } from "@shared/lib/contentTypes";
import { joinNames } from "@shared/lib/joinNames";
import { LIBRARY_TYPES } from "@features/library/libraryTypes";
import { SPACE } from "@theme/tokens";

/** Types add up, and none of them means everything. */
export function TypeFilterSheet({
  visible,
  onClose,
  types,
  selected,
  onChange,
}: {
  visible: boolean;
  onClose: () => void;
  types: UrnType[];
  selected: UrnType[];
  onChange: (types: UrnType[]) => void;
}) {
  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader
        title="Filter"
        actions={
          selected.length > 0
            ? [{ label: "Clear", tone: "muted", onPress: () => onChange([]) }]
            : undefined
        }
      />
      <SheetScroll contentContainerStyle={{ paddingTop: SPACE.sm }}>
        <SheetSection title="Show only">
          {types.map((type) => (
            <Chip
              key={type}
              label={LIBRARY_TYPES[type].labelPlural}
              icon={CONTENT_ICONS[type]}
              selected={selected.includes(type)}
              onPress={() =>
                onChange(
                  // In the order of the sheet, so the same choice always asks the same question.
                  types.filter((other) => selected.includes(other) !== (other === type)),
                )
              }
            />
          ))}
        </SheetSection>
      </SheetScroll>
    </BottomSheet>
  );
}

/** Says above the list that it is not complete, and undoes that. */
export function ActiveTypeFilter({
  selected,
  onClear,
}: {
  selected: UrnType[];
  onClear: () => void;
}) {
  if (selected.length === 0) return null;
  const names = joinNames(selected.map((type) => LIBRARY_TYPES[type].labelPlural.toLowerCase()));
  return (
    <SectionHeader
      title={`Only ${names}`}
      action={{ label: "Show all", onPress: onClear }}
      style={{ paddingTop: SPACE.sm }}
    />
  );
}

export function NothingOfType({ onClear }: { onClear: () => void }) {
  return (
    <NoMatches
      text="Pick other types, or look at everything."
      action={{ label: "Show all", onPress: onClear }}
    />
  );
}
