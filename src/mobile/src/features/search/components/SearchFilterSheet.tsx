import React from "react";
import { StyleSheet } from "react-native";
import { NO_FILTERS, filterCount } from "@features/search/searchFilters";
import type { SearchFilters } from "@features/search/searchFilters";
import { useTags } from "@features/tags/useTags";
import { BottomSheet } from "@shared/components/BottomSheet";
import { ColorDot } from "@shared/components/ColorDot";
import { ListGroup } from "@shared/components/ListGroup";
import { PartState } from "@shared/components/PartState";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetScroll } from "@shared/components/SheetScroll";
import { SheetChip, SheetSection } from "@shared/components/SheetSection";
import { ToggleRow } from "@shared/components/ToggleRow";
import { SPACE } from "@theme/tokens";

// The most used ones. Any other tag has its own page in the library.
const TAGS_SHOWN = 24;

export function SearchFilterSheet({
  visible,
  onClose,
  filters,
  onChange,
}: {
  visible: boolean;
  onClose: () => void;
  filters: SearchFilters;
  onChange: (filters: SearchFilters) => void;
}) {
  const tagsQuery = useTags("");
  const tags = (tagsQuery.data ?? []).filter(
    (tag, index) => index < TAGS_SHOWN || filters.tags.includes(tag.name),
  );
  const toggleTag = (name: string) =>
    onChange({
      ...filters,
      tags: filters.tags.includes(name)
        ? filters.tags.filter((other) => other !== name)
        : [...filters.tags, name],
    });
  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader
        title="Filter"
        actions={
          filterCount(filters) > 0
            ? [{ label: "Clear", tone: "muted", onPress: () => onChange(NO_FILTERS) }]
            : undefined
        }
      />
      <SheetScroll contentContainerStyle={styles.content}>
        <ListGroup>
          <ToggleRow
            label="Only what you made"
            value={filters.mine}
            onValueChange={(mine) => onChange({ ...filters, mine })}
          />
        </ListGroup>
        <PartState query={tagsQuery} what="Tags" quiet />
        {tags.length > 0 ? (
          <SheetSection title="With a tag">
            {tags.map((tag) => (
              <SheetChip
                key={tag.id}
                label={tag.name}
                tint={tag.color}
                selected={filters.tags.includes(tag.name)}
                onPress={() => toggleTag(tag.name)}
              >
                <ColorDot color={tag.color} bare />
              </SheetChip>
            ))}
          </SheetSection>
        ) : null}
      </SheetScroll>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  content: { paddingTop: SPACE.sm, gap: SPACE.xl },
});
