import React, { useMemo, useState } from "react";
import { StyleSheet } from "react-native";
import { CalendarBlank } from "phosphor-react-native";
import { groupEventsByDay } from "@features/calendar/calendarLayout";
import type { SerializedEvent } from "@features/calendar/calendarSerializer";
import type { GridProps } from "@features/calendar/components/DayGrid";
import { EventBar } from "@features/calendar/components/EventBlock";
import { eventLook } from "@features/calendar/components/eventLook";
import { EmptyState } from "@shared/components/EmptyState";
import { ListRow } from "@shared/components/ListRow";
import { NoMatches } from "@shared/components/NoMatches";
import { ScreenList } from "@shared/components/ScreenList";
import { ScreenStateContext, createScreenState } from "@shared/components/screenState";
import { SectionHeader } from "@shared/components/SectionHeader";
import { StatusPill } from "@shared/components/StatusPill";
import { useTheme } from "@shared/hooks/useTheme";
import { parseCalendarDate } from "@shared/lib/dateFormatting";
import { addDays } from "@shared/lib/days";
import { localDayKey } from "@shared/lib/zonedTime";
import { SPACE } from "@theme/tokens";

type AgendaItem =
  | { kind: "day"; key: string; label: string }
  | { kind: "event"; key: string; event: SerializedEvent };

function dayLabel(dayKey: string, today: Date): string {
  const day = parseCalendarDate(dayKey);
  const date = day.toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
  });
  if (dayKey === localDayKey(today)) return `Today, ${date}`;
  if (dayKey === localDayKey(addDays(today, 1))) return `Tomorrow, ${date}`;
  return date;
}

/** Events day by day from a date on. */
export function AgendaList({
  today,
  fromKey,
  onClearFilters,
  events,
  colorOf,
  liveChannelIds,
  onEventPress,
  onCreate,
  refresh,
}: Omit<GridProps, "countsAsConflict"> & {
  today: Date;
  /** The first day of the list. Longer events that began before it start here. */
  fromKey: string;
  /** Set while filters are on, when an empty list does not mean a free calendar. */
  onClearFilters?: () => void;
  onCreate: () => void;
}) {
  // The row with the periods stays where it is, so the header keeps its color while this scrolls.
  const [scroll] = useState(() => createScreenState("plain"));
  const items = useMemo<AgendaItem[]>(
    () =>
      [...groupEventsByDay(events)]
        .filter(([dayKey]) => dayKey >= fromKey)
        .sort(([a], [b]) => a.localeCompare(b))
        .flatMap(([dayKey, dayEvents]) => [
          { kind: "day" as const, key: dayKey, label: dayLabel(dayKey, today) },
          ...dayEvents.map((event) => ({
            kind: "event" as const,
            key: `${dayKey}:${event.id}`,
            event,
          })),
        ]),
    [events, fromKey, today],
  );

  return (
    <ScreenStateContext.Provider value={scroll}>
      <ScreenList
        data={items}
        keyExtractor={(item) => item.key}
        renderItem={({ item }) =>
          item.kind === "day" ? (
            <SectionHeader title={item.label} style={styles.day} />
          ) : (
            <AgendaRow
              event={item.event}
              color={colorOf(item.event)}
              liveChannelIds={liveChannelIds}
              onPress={() => onEventPress(item.event.id)}
            />
          )
        }
        empty={
          onClearFilters ? (
            <NoMatches
              text="Your filters hide the rest of the next 30 days."
              action={{ label: "Clear filters", onPress: onClearFilters }}
            />
          ) : (
            <EmptyState
              icon={CalendarBlank}
              title="Nothing planned"
              text="The next 30 days are free."
              action={{ label: "New event", onPress: onCreate }}
            />
          )
        }
        refresh={refresh}
      />
    </ScreenStateContext.Provider>
  );
}

function AgendaRow({
  event,
  color,
  liveChannelIds,
  onPress,
}: {
  event: SerializedEvent;
  color: string;
  liveChannelIds: ReadonlySet<string>;
  onPress: () => void;
}) {
  const T = useTheme();
  const look = eventLook(event, color, liveChannelIds, T);
  const pill = look.live ? (
    <StatusPill label="Live" tone="success" />
  ) : look.cancelled ? (
    <StatusPill label="Cancelled" />
  ) : look.tentative ? (
    <StatusPill label="Tentative" />
  ) : look.outOfOffice ? (
    <StatusPill label="Out of office" />
  ) : undefined;
  return (
    <ListRow
      leading={<EventBar color={look.bar} style={styles.bar} />}
      title={look.title}
      muted={look.cancelled}
      titleAccessory={pill}
      subtitle={[look.time, event.location].filter(Boolean).join(" \u00b7 ")}
      accessibilityLabel={look.spoken}
      onPress={onPress}
    />
  );
}

const styles = StyleSheet.create({
  day: { paddingTop: SPACE.lg },
  bar: { height: 40, borderRadius: 1.5 },
});
