import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import {
  router,
  useFocusEffect,
  useLocalSearchParams,
  useNavigation,
  useScrollToTop,
} from "expo-router";
import { HeaderHeightContext } from "expo-router/react-navigation";
import { ContentType } from "@uniffy/proto/common/v1/common_pb";
import { useDateTimePrefs } from "@core/datetimePrefs";
import { useAuth } from "@core/providers/AuthContext";
import { eventCoversDay } from "@features/calendar/calendarLayout";
import { memberCommitments, resolveEventColor } from "@features/calendar/calendarList";
import type { SerializedCalendar, SerializedEvent } from "@features/calendar/calendarSerializer";
import { AgendaList } from "@features/calendar/components/AgendaList";
import { CalendarFilterSheet } from "@features/calendar/components/CalendarFilterSheet";
import { DayGrid } from "@features/calendar/components/DayGrid";
import { MonthGrid } from "@features/calendar/components/MonthGrid";
import { PeriodRail } from "@features/calendar/components/PeriodRail";
import { WeekGrid } from "@features/calendar/components/WeekGrid";
import { blocksTime } from "@features/calendar/eventDisplay";
import { monthTitle, railUnitFor, resolveRailSelection } from "@features/calendar/periodRail";
import type { CalendarView, RailItem } from "@features/calendar/periodRail";
import {
  useCalendarPolicy,
  useCalendars,
  useCategories,
  useEventsInRange,
} from "@features/calendar/useCalendar";
import { useCalendarFilters } from "@features/calendar/useCalendarFilters";
import { useSetCalendarVisibility } from "@features/calendar/useCalendarMutations";
import { useActiveCalls } from "@features/calls/useCallsState";
import { useOffline } from "@shared/hooks/useOffline";
import { usePullRefresh } from "@shared/hooks/usePullRefresh";
import { useTags } from "@features/tags/useTags";
import { Chip } from "@shared/components/Chip";
import { ControlRow } from "@shared/components/ControlRow";
import { ErrorState } from "@shared/components/ErrorState";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { FilterButton } from "@shared/components/FilterButton";
import { LoadingState } from "@shared/components/LoadingState";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { usePopoverMenu } from "@shared/components/usePopoverMenu";
import { useTheme } from "@shared/hooks/useTheme";
import { parseCalendarDate } from "@shared/lib/dateFormatting";
import { addDays, isSameDay, startOfMonth, startOfWeek } from "@shared/lib/days";
import { readState } from "@shared/lib/failedRead";
import {
  instantFromZonedWall,
  localDayKey,
  zonedDayKey,
  zonedMinutesSinceMidnight,
} from "@shared/lib/zonedTime";
import { ShareSheet } from "@shared/permissions/ShareSheet";
import { isIOS } from "@theme/platform";
import { SPACE } from "@theme/tokens";

const VIEWS: { key: CalendarView; label: string }[] = [
  { key: "day", label: "Day" },
  { key: "week", label: "Week" },
  { key: "month", label: "Month" },
  { key: "agenda", label: "Agenda" },
];
const AGENDA_DAYS = 30;
const CLOCK_MS = 30_000;

/** The current time while the screen is open. The tab stays mounted, and its clock would run on. */
function useClock(): Date {
  const [now, setNow] = useState(() => new Date());
  useFocusEffect(
    useCallback(() => {
      setNow(new Date());
      const timer = setInterval(() => setNow(new Date()), CLOCK_MS);
      return () => clearInterval(timer);
    }, []),
  );
  return now;
}

/** First and last day of a view. The grids show whole weeks. */
function visibleDays(view: CalendarView, date: Date, weekStartsOn: 0 | 1 | 6): [Date, Date] {
  if (view === "agenda") return [date, addDays(date, AGENDA_DAYS)];
  if (view === "month") {
    const first = startOfMonth(date);
    const next = new Date(first.getFullYear(), first.getMonth() + 1, 1);
    return [
      startOfWeek(first, weekStartsOn),
      addDays(startOfWeek(addDays(next, -1), weekStartsOn), 7),
    ];
  }
  const first = startOfWeek(date, weekStartsOn);
  return [first, addDays(first, 7)];
}

export function CalendarScreen() {
  const T = useTheme();
  const headerHeight = useContext(HeaderHeightContext) ?? 0;
  const { user } = useAuth();
  const { timeZone, weekStartsOn } = useDateTimePrefs();
  const now = useClock();
  const todayKey = zonedDayKey(now, timeZone);
  const today = useMemo(() => parseCalendarDate(todayKey), [todayKey]);

  const [view, setView] = useState<CalendarView>("day");
  const [date, setDate] = useState(today);
  const [scrollKey, setScrollKey] = useState(0);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [sharedCalendar, setSharedCalendar] = useState<SerializedCalendar | null>(null);
  const filters = useCalendarFilters();

  const { startIso, endIso } = useMemo(() => {
    // Midnights of the display zone, so an event close to the edge of a day is part of the answer.
    const midnight = (day: Date) =>
      instantFromZonedWall(localDayKey(day), "00:00", timeZone).toISOString();
    const [first, end] = visibleDays(view, date, weekStartsOn);
    return { startIso: midnight(first), endIso: midnight(end) };
  }, [view, date, weekStartsOn, timeZone]);

  const offline = useOffline();
  const eventsQuery = useEventsInRange(startIso, endIso);
  const calendarsQuery = useCalendars();
  const categoriesQuery = useCategories();
  const tagsQuery = useTags("");
  const activeCalls = useActiveCalls();
  const liveChannelIds = useMemo(() => new Set(Object.keys(activeCalls)), [activeCalls]);
  const calendarPolicy = useCalendarPolicy();
  const queryClient = useQueryClient();
  const refresh = usePullRefresh(eventsQuery.refetch);

  const { calendar: linkedCalendarId } = useLocalSearchParams<{ calendar?: string }>();
  const { mutate: setLinkedVisibility } = useSetCalendarVisibility();
  const navigation = useNavigation();
  // The screen stays mounted, so a link applies when its param arrives, and the param goes once it
  // did. The next link to the same calendar opens it again.
  useEffect(() => {
    if (!linkedCalendarId || !calendarsQuery.data) return;
    navigation.setParams({ calendar: undefined } as never);
    const linked = calendarsQuery.data.find((calendar) => calendar.id === linkedCalendarId);
    if (!linked) return;
    if (linked.isHidden) setLinkedVisibility({ calendarId: linked.id, hidden: false });
    // eslint-disable-next-line react/react-compiler
    setSharedCalendar(linked);
  }, [linkedCalendarId, calendarsQuery.data, setLinkedVisibility, navigation]);

  const calendarsById = useMemo(
    () => new Map((calendarsQuery.data ?? []).map((calendar) => [calendar.id, calendar])),
    [calendarsQuery.data],
  );
  const categoriesById = useMemo(
    () => new Map((categoriesQuery.data ?? []).map((category) => [category.id, category])),
    [categoriesQuery.data],
  );
  const colorOf = useCallback(
    (event: SerializedEvent) =>
      resolveEventColor(event, calendarsById, categoriesById, T.accentText),
    [calendarsById, categoriesById, T.accentText],
  );
  const countsAsConflict = useMemo(() => {
    const calendars = calendarsQuery.data ?? [];
    // A followed feed or a connected account is the schedule of someone else, unless its owner
    // counts it as busy.
    const isFollowed = ({ section }: SerializedCalendar) =>
      section === "subscribed" || section === "connected";
    const idsOf = (keep: (calendar: SerializedCalendar) => boolean) =>
      new Set(calendars.filter(keep).map((calendar) => calendar.id));
    const isMine = memberCommitments(
      user?.id,
      idsOf((calendar) =>
        isFollowed(calendar) ? calendar.countsAsBusy : calendar.section === "mine",
      ),
      idsOf((calendar) => isFollowed(calendar) && !calendar.countsAsBusy),
    );
    return (event: SerializedEvent) => blocksTime(event) && isMine(event);
  }, [calendarsQuery.data, user?.id]);

  const { matches } = filters;
  const events = useMemo(
    () => (eventsQuery.data ?? []).filter(matches),
    [eventsQuery.data, matches],
  );
  const dayKey = localDayKey(date);
  const dayEvents = useMemo(
    () => events.filter((event) => eventCoversDay(event, dayKey)),
    [events, dayKey],
  );
  const weekDays = useMemo(() => {
    const first = startOfWeek(date, weekStartsOn);
    return Array.from({ length: 7 }, (_, index) => addDays(first, index));
  }, [date, weekStartsOn]);

  const goToToday = () => {
    setDate(today);
    setScrollKey((key) => key + 1);
  };
  const latestGoToToday = useRef(goToToday);
  useEffect(() => {
    latestGoToToday.current = goToToday;
  });
  // The bar asks for the start of the page when the open tab is chosen again. Here that is today.
  useScrollToTop(useRef({ scrollToTop: () => latestGoToToday.current() }));

  const selectPeriod = useCallback(
    (item: RailItem) =>
      setDate((current) =>
        resolveRailSelection({
          unit: railUnitFor(view),
          viewMode: view,
          item,
          current,
          today,
          weekStartsOn,
        }),
      ),
    [view, today, weekStartsOn],
  );
  const openDay = (day: Date) => {
    setDate(day);
    setView("day");
  };
  const openEvent = (id: string) => router.push(`/calendar/${id}`);
  const createEvent = () => router.push("/calendar/create");

  const {
    anchorRef: viewAnchor,
    open: openViewMenu,
    menu: viewMenu,
  } = usePopoverMenu([
    {
      items: VIEWS.map(({ key, label }) => ({
        key,
        label,
        selected: key === view,
        onPress: () => setView(key),
      })),
    },
  ]);

  // Once a period was drawn, the next one keeps the empty grid in place while its events load.
  const [drawn, setDrawn] = useState(false);
  const loaded = !!eventsQuery.data;
  if (loaded && !drawn) setDrawn(true);

  const nowMin = zonedMinutesSinceMidnight(now, timeZone);
  const shared = { colorOf, countsAsConflict, liveChannelIds, onEventPress: openEvent, refresh };

  return (
    <Screen
      header={
        <ScreenHeader
          variant="root"
          compact
          title={monthTitle(date)}
          actions={[
            { key: "today", label: "Today", icon: HEADER_ICONS.today, onPress: goToToday },
            { key: "new", label: "New event", icon: HEADER_ICONS.add, onPress: createEvent },
          ]}
        />
      }
    >
      <View style={[styles.page, { paddingTop: isIOS ? headerHeight : 0 }]}>
        <View style={[styles.periods, { borderBottomColor: T.border }]}>
          <ControlRow
            trailing={
              <FilterButton
                count={filters.activeCount}
                label="Calendars and filters"
                onPress={() => setFiltersOpen(true)}
              />
            }
          >
            <View style={styles.row}>
              <Chip
                ref={viewAnchor}
                label={VIEWS.find(({ key }) => key === view)?.label ?? ""}
                caret
                onPress={openViewMenu}
                accessibilityHint="Changes the view"
                testID="calendar-view"
              />
              <PeriodRail
                view={view}
                date={date}
                today={today}
                weekStartsOn={weekStartsOn}
                onSelect={selectPeriod}
              />
            </View>
          </ControlRow>
        </View>

        {readState(eventsQuery) === "error" ? (
          <ErrorState
            title="Events could not be loaded"
            retrying={eventsQuery.isFetching}
            onRetry={() => void eventsQuery.refetch()}
          />
        ) : !loaded && (offline || !drawn) ? (
          <LoadingState leading="none" />
        ) : (
          <View style={styles.page}>
            {view === "day" ? (
              <DayGrid
                {...shared}
                dayKey={dayKey}
                events={dayEvents}
                nowMin={isSameDay(date, today) ? nowMin : undefined}
                scrollKey={scrollKey}
              />
            ) : view === "week" ? (
              <WeekGrid
                {...shared}
                days={weekDays}
                today={today}
                events={events}
                nowMin={nowMin}
                scrollKey={scrollKey}
                onDayPress={openDay}
              />
            ) : view === "month" ? (
              <MonthGrid
                {...shared}
                month={date}
                today={today}
                weekStartsOn={weekStartsOn}
                events={events}
                onDayPress={openDay}
              />
            ) : loaded ? (
              <AgendaList
                {...shared}
                events={events}
                today={today}
                fromKey={dayKey}
                onClearFilters={filters.activeCount > 0 ? filters.clear : undefined}
                onCreate={createEvent}
              />
            ) : null}
            {loaded ? null : (
              <ActivityIndicator
                size="small"
                color={T.textDim}
                style={styles.spinner}
                accessibilityLabel="Loading events"
              />
            )}
          </View>
        )}
      </View>

      {viewMenu}
      <CalendarFilterSheet
        visible={filtersOpen}
        onClose={() => setFiltersOpen(false)}
        calendars={calendarsQuery}
        onShareCalendar={(calendar) => {
          setFiltersOpen(false);
          setSharedCalendar(calendar);
        }}
        categories={categoriesQuery}
        tags={tagsQuery}
        filters={filters}
      />
      <ShareSheet
        visible={sharedCalendar !== null}
        onClose={() => {
          setSharedCalendar(null);
          // Leaving a calendar, or opening it to the organization, changes what this list holds.
          queryClient.invalidateQueries({ queryKey: ["calendars"] });
          queryClient.invalidateQueries({ queryKey: ["events-range"] });
        }}
        contentType={ContentType.CALENDAR}
        contentId={sharedCalendar?.id ?? ""}
        // The whole organization is a choice only where the policy lets this member make it.
        hiddenModes={
          calendarPolicy.data?.canShareCalendarsOrgWide === false ? ["OPEN_TO_ORG"] : undefined
        }
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  periods: { borderBottomWidth: StyleSheet.hairlineWidth },
  row: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
  spinner: { position: "absolute", top: SPACE.lg, alignSelf: "center" },
});
