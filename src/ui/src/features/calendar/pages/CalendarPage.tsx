import { useEffect, useRef, useCallback } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { useDocumentTitle } from "@/shared/hooks/useDocumentTitle";
import { useAppSelector, useAppDispatch } from "@/app/hooks";
import { useShortcutHandler } from "@/features/settings";
import { cn } from "@/shared/utils/cn";
import { AppHeader } from "@/components/layout/AppHeader";
import { CalendarLayout, LeftSidebar, MainContent } from "@/features/calendar/components/layout";
import { QuickEventModal } from "@/features/calendar/components/modals/QuickEventModal";
import { AddCategoryModal } from "@/features/calendar/components/modals/AddCategoryModal";
import { CreateTemplateModal } from "@/features/calendar/components/modals/CreateTemplateModal";
import { ConnectionsModal } from "@/features/calendar/components/connections/ConnectionsModal";
import { openConnectionsDialog } from "@/features/calendar/store/calendarConnectionsSlice";
import { CONNECTIONS_PARAM, focusedConnectionId } from "@/features/calendar/utils/connectionRoutes";
import {
  closeEventModal,
  closeAddCategoryModal,
  closeCreateTemplateModal,
  selectEvent,
  setCurrentDate,
  toggleSidebar,
} from "@/features/calendar/store";
import {
  fetchEventsInRange,
  fetchCategories,
  fetchEvent,
} from "@/features/calendar/store/calendarThunks";
import {
  fetchCalendarPolicy,
  fetchCalendars,
  setCalendarVisibility,
} from "@/features/calendar/store/calendarsThunks";
import { displayParts, eventDayKey, instantDayKey, parseISO } from "@/features/calendar/utils";
import { useContentAccessRefetch } from "@/features/notifications/hooks/useContentAccessRefetch";
import { subscribeContentRefresh } from "@/features/notifications/contentChangedEmitter";
import { ContentType } from "@uniffy/proto/common/v1/common_pb";

/** Fractional wall-clock hour of an instant on the display zone's clock. */
function displayHourOf(instant: string): number {
  const { hours, minutes } = displayParts(instant);
  return hours + minutes / 60;
}

export function CalendarPage() {
  const dispatch = useAppDispatch();
  const { eventId: pathEventId } = useParams<{ eventId: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const eventId = pathEventId || searchParams.get("event");
  const linkedCalendarId = searchParams.get("calendar");
  const linkedConnections = searchParams.get(CONNECTIONS_PARAM);
  const currentDate = useAppSelector((state) => state.calendarUi.currentDate);
  const currentOrganizationId = useAppSelector((state) => state.auth.currentOrganizationId);

  const isZenMode = useAppSelector((state) => state.zenMode.isActive);
  // Guards against re-fetching when the same eventId stays in the URL.
  const handledEventIdRef = useRef<string | null>(null);
  const {
    isEventModalOpen,
    isAddCategoryModalOpen,
    isCreateTemplateModalOpen,
    selectedEventId,
    eventModalPrefill,
  } = useAppSelector((state) => state.calendarUi);

  const events = useAppSelector((state) => state.calendar.events);
  const selectedEvent = selectedEventId ? events[selectedEventId] : null;
  const pageTitle = selectedEvent?.title || "Calendar";
  useDocumentTitle(pageTitle);

  const handleToggleSidebar = useCallback(() => {
    dispatch(toggleSidebar());
  }, [dispatch]);

  useShortcutHandler("app.toggleSidebar", handleToggleSidebar);

  useEffect(() => {
    if (!currentOrganizationId) return;

    dispatch(fetchCategories());
    dispatch(fetchCalendars());
    dispatch(fetchCalendarPolicy());
  }, [dispatch, currentOrganizationId]);

  // /calendar?calendar={id} opens from a calendar mention: make sure it is shown.
  const calendars = useAppSelector((state) => state.calendar.calendars);
  const calendarsSettled = useAppSelector(
    (state) =>
      !state.calendar.loading.calendars &&
      (state.calendar.calendarOrder.length > 0 || state.calendar.errors.calendars !== null),
  );
  const linkedCalendar = linkedCalendarId ? calendars[linkedCalendarId] : undefined;
  useEffect(() => {
    if (!linkedCalendarId) return;
    // A calendar the member cannot see never appears; drop the link once the list is in.
    if (!linkedCalendar && !calendarsSettled) return;
    if (linkedCalendar?.isHidden) {
      dispatch(setCalendarVisibility({ calendarId: linkedCalendar.id, hidden: false }));
    }
    setSearchParams(
      (params) => {
        params.delete("calendar");
        return params;
      },
      { replace: true },
    );
  }, [dispatch, linkedCalendarId, linkedCalendar, calendarsSettled, setSearchParams]);

  // /calendar?connections={id|all} comes from the connect callback and reconnect notices.
  useEffect(() => {
    if (linkedConnections === null) return;
    dispatch(openConnectionsDialog(focusedConnectionId(linkedConnections)));
    setSearchParams(
      (params) => {
        params.delete(CONNECTIONS_PARAM);
        return params;
      },
      { replace: true },
    );
  }, [dispatch, linkedConnections, setSearchParams]);

  // Search previews use ?event= while direct mentions can use /calendar/:eventId.
  useEffect(() => {
    if (!currentOrganizationId || !eventId) {
      handledEventIdRef.current = null;
      return;
    }
    if (handledEventIdRef.current === eventId) return;

    handledEventIdRef.current = eventId;

    dispatch(selectEvent(eventId));

    dispatch(fetchEvent(eventId))
      .unwrap()
      .then((event) => {
        if (event.id !== eventId) dispatch(selectEvent(event.id));
        // Snap the calendar to the event's date so the selection is visible.
        const eventDate = eventDayKey(event);
        if (eventDate !== currentDate) {
          dispatch(setCurrentDate(eventDate));
        }
      })
      .catch(() => {
        // The detail modal surfaces fetch errors.
      });
  }, [dispatch, eventId, currentOrganizationId, currentDate]);

  const refetchVisibleEvents = useCallback(() => {
    if (!currentOrganizationId) return;

    const date = new Date(currentDate);
    const startDate = new Date(date.getFullYear(), date.getMonth() - 1, 1);
    const endDate = new Date(date.getFullYear(), date.getMonth() + 2, 0);

    dispatch(
      fetchEventsInRange({
        startDate: startDate.toISOString(),
        endDate: endDate.toISOString(),
      }),
    );
  }, [dispatch, currentDate, currentOrganizationId]);

  useEffect(() => {
    refetchVisibleEvents();
  }, [refetchVisibleEvents]);

  // An event shared with this user or flipped to OPEN_TO_ORG won't be in the
  // current range fetch; refetch the visible window when access changes.
  useContentAccessRefetch(ContentType.CALENDAR_EVENT, refetchVisibleEvents);

  // A calendar shared with, or withdrawn from, this member changes both the
  // list and which events the grid holds.
  const refetchCalendars = useCallback(() => {
    dispatch(fetchCalendars());
    refetchVisibleEvents();
  }, [dispatch, refetchVisibleEvents]);
  useContentAccessRefetch(ContentType.CALENDAR, refetchCalendars);
  useEffect(() => {
    const stopEvents = subscribeContentRefresh(
      ContentType.CALENDAR_EVENT,
      null,
      refetchVisibleEvents,
    );
    const stopCalendars = subscribeContentRefresh(ContentType.CALENDAR, null, refetchCalendars);
    return () => {
      stopEvents();
      stopCalendars();
    };
  }, [refetchVisibleEvents, refetchCalendars]);

  return (
    <>
      <AppHeader />
      <div
        className={cn(
          "bg-background transition-[height] duration-300 ease-in-out",
          isZenMode ? "h-dvh delay-150" : "h-[calc(100dvh-3rem)] delay-0",
        )}
      >
        <CalendarLayout sidebar={<LeftSidebar />} mainContent={<MainContent />} />
      </div>

      <QuickEventModal
        isOpen={isEventModalOpen}
        onClose={() => dispatch(closeEventModal())}
        prefill={eventModalPrefill}
        initialDate={
          eventModalPrefill?.startTime
            ? parseISO(eventModalPrefill.date || instantDayKey(eventModalPrefill.startTime))
            : undefined
        }
        initialStartHour={
          eventModalPrefill?.startTime ? displayHourOf(eventModalPrefill.startTime) : undefined
        }
        initialEndHour={
          eventModalPrefill?.endTime ? displayHourOf(eventModalPrefill.endTime) : undefined
        }
      />

      <AddCategoryModal
        isOpen={isAddCategoryModalOpen}
        onClose={() => dispatch(closeAddCategoryModal())}
      />

      <ConnectionsModal />

      <CreateTemplateModal
        isOpen={isCreateTemplateModalOpen}
        onClose={() => dispatch(closeCreateTemplateModal())}
      />
    </>
  );
}
