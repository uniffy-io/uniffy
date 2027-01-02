import React from "react";
import { User } from "phosphor-react-native";
import { ChipRow } from "@shared/components/ChipRow";
import { ControlRow } from "@shared/components/ControlRow";
import { FilterButton } from "@shared/components/FilterButton";
import type { SerializedView } from "@features/projects/projectsSerializer";

type ViewTabsProps = {
  views: SerializedView[];
  activeId: string | undefined;
  filterCount: number;
  onSelect: (viewId: string) => void;
  /** Left out where nothing can be filtered. */
  onFilter?: () => void;
};

/** The one row under the header of a project: its views, and the filter of the open one. */
export function ViewTabs({ views, activeId, filterCount, onSelect, onFilter }: ViewTabsProps) {
  return (
    <ControlRow
      trailing={onFilter ? <FilterButton count={filterCount} onPress={onFilter} /> : undefined}
    >
      <ChipRow
        items={views.map((view) => ({
          value: view.id,
          label: view.name,
          icon: view.visibility === "personal" ? User : undefined,
        }))}
        value={activeId ?? ""}
        onChange={onSelect}
        accessibilityLabel="Views"
      />
    </ControlRow>
  );
}
