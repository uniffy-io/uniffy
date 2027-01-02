import React from "react";
import { StyleSheet, View } from "react-native";
import { Check, ShareNetwork } from "phosphor-react-native";
import { CALENDAR_SECTIONS, connectionHint } from "@features/calendar/calendarList";
import type { SerializedCalendar } from "@features/calendar/calendarSerializer";
import type { useCalendars, useCategories } from "@features/calendar/useCalendar";
import type { CalendarFilters } from "@features/calendar/useCalendarFilters";
import { useSetCalendarVisibility } from "@features/calendar/useCalendarMutations";
import type { useTags } from "@features/tags/useTags";
import { BottomSheet } from "@shared/components/BottomSheet";
import { ColorDot } from "@shared/components/ColorDot";
import { IconButton } from "@shared/components/IconButton";
import { ListGroup } from "@shared/components/ListGroup";
import { ListRow } from "@shared/components/ListRow";
import { PartState } from "@shared/components/PartState";
import { SectionHeader } from "@shared/components/SectionHeader";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetScroll } from "@shared/components/SheetScroll";
import { SheetSearchBar } from "@shared/components/SheetSearchBar";
import { SheetChip, SheetSection } from "@shared/components/SheetSection";
import { StatusPill } from "@shared/components/StatusPill";
import { ToggleRow } from "@shared/components/ToggleRow";
import { useTheme } from "@shared/hooks/useTheme";
import { roleCanManage } from "@shared/permissions/contentRoles";
import { inkOn } from "@theme/contrast";
import { SPACE } from "@theme/tokens";

type CalendarFilterSheetProps = {
  visible: boolean;
  onClose: () => void;
  calendars: ReturnType<typeof useCalendars>;
  /** Opens sharing for a calendar. Members without manage rights only see who has access. */
  onShareCalendar: (calendar: SerializedCalendar) => void;
  categories: ReturnType<typeof useCategories>;
  tags: ReturnType<typeof useTags>;
  filters: CalendarFilters;
};

export function CalendarFilterSheet({
  visible,
  onClose,
  calendars,
  onShareCalendar,
  categories,
  tags,
  filters,
}: CalendarFilterSheetProps) {
  const setVisibility = useSetCalendarVisibility();
  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader
        title="Calendars and filters"
        actions={
          filters.activeCount > 0
            ? [{ label: "Clear filters", tone: "muted", onPress: filters.clear }]
            : undefined
        }
      />
      <SheetScroll contentContainerStyle={styles.content}>
        <PartState query={calendars} what="Calendars" />
        {CALENDAR_SECTIONS.map(({ section, title }) => {
          const rows = (calendars.data ?? []).filter((calendar) => calendar.section === section);
          if (rows.length === 0) return null;
          return (
            <View key={section}>
              <SectionHeader title={title} style={styles.section} />
              {rows.map((calendar) => (
                <CalendarRow
                  key={calendar.id}
                  calendar={calendar}
                  onToggle={() =>
                    setVisibility.mutate({ calendarId: calendar.id, hidden: !calendar.isHidden })
                  }
                  onShare={() => onShareCalendar(calendar)}
                />
              ))}
            </View>
          );
        })}

        <SectionHeader title="Filters" style={styles.section} />
        <SheetSearchBar
          value={filters.query}
          onChangeText={filters.setQuery}
          placeholder="Search title or description"
        />
        <ListGroup>
          <ToggleRow
            label="Focus time only"
            value={filters.focusOnly}
            onValueChange={filters.toggleFocus}
          />
        </ListGroup>
        {categories.data ? (
          <PartState query={tags} what="Tags" quiet />
        ) : (
          <PartState query={categories} what="Categories" quiet />
        )}
        {categories.data?.length ? (
          <View style={styles.chips}>
            <SheetSection title="Categories">
              {categories.data.map((category) => (
                <SheetChip
                  key={category.id}
                  label={category.name}
                  selected={filters.categoryIds.has(category.id)}
                  onPress={() => filters.toggleCategory(category.id)}
                />
              ))}
              {/* Events without a category have an empty id. Without this chip they could not come
                  back into a filtered view. */}
              <SheetChip
                label="No category"
                selected={filters.categoryIds.has("")}
                onPress={() => filters.toggleCategory("")}
              />
            </SheetSection>
          </View>
        ) : null}
        {tags.data?.length ? (
          <View style={styles.chips}>
            <SheetSection title="Tags">
              {tags.data.map((tag) => (
                <SheetChip
                  key={tag.id}
                  label={tag.name}
                  tint={tag.color}
                  selected={filters.tagIds.has(tag.id)}
                  onPress={() => filters.toggleTag(tag.id)}
                >
                  <ColorDot color={tag.color} bare />
                </SheetChip>
              ))}
            </SheetSection>
          </View>
        ) : null}
      </SheetScroll>
    </BottomSheet>
  );
}

function CalendarRow({
  calendar,
  onToggle,
  onShare,
}: {
  calendar: SerializedCalendar;
  onToggle: () => void;
  onShare: () => void;
}) {
  const shown = !calendar.isHidden;
  const warning = calendar.needsReconnect
    ? "Reconnect on the web to resume syncing"
    : calendar.feedBroken
      ? "This calendar stopped updating"
      : undefined;
  const hint = warning ?? connectionHint(calendar);
  const share = {
    label: roleCanManage(calendar.userRole)
      ? `Share ${calendar.label}`
      : `Who has access to ${calendar.label}`,
    onPress: onShare,
  };
  return (
    <ListRow
      leading={<ShownMark color={calendar.color} shown={shown} />}
      title={calendar.label}
      subtitle={hint}
      subtitleLines={2}
      titleAccessory={
        warning ? (
          <StatusPill label={calendar.needsReconnect ? "Reconnect" : "Outdated"} tone="warning" />
        ) : undefined
      }
      separator={false}
      onPress={onToggle}
      accessibilityRole="checkbox"
      checked={shown}
      accessibilityLabel={[`Show ${calendar.label}`, hint].filter(Boolean).join(", ")}
      spokenActions={calendar.isReadOnly ? undefined : [share]}
      trailing={
        calendar.isReadOnly ? undefined : (
          <IconButton
            icon={ShareNetwork}
            iconSize={20}
            tone="secondary"
            {...share}
            style={styles.share}
          />
        )
      }
    />
  );
}

function ShownMark({ color, shown }: { color: string; shown: boolean }) {
  const T = useTheme();
  return (
    <View
      style={[
        styles.mark,
        shown ? { backgroundColor: color } : { borderWidth: 2, borderColor: T.outline },
      ]}
    >
      {shown ? <Check size={14} color={inkOn(color)} weight="bold" /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  content: { paddingBottom: SPACE.sm },
  section: { paddingTop: SPACE.md },
  chips: { paddingTop: SPACE.md },
  mark: {
    width: 24,
    height: 24,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  // The icon ends at the margin, and its target reaches the edge of the sheet.
  share: { marginRight: -SPACE.md, marginVertical: -SPACE.sm },
});
