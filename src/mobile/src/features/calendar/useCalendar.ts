import { useCallback } from "react";
import { keepPreviousData, queryOptions, useQuery } from "@tanstack/react-query";
import { throwIfAborted } from "@core/api/throwIfAborted";
import { useAuth } from "@core/providers/AuthContext";
import { isoToTimestamp } from "@shared/lib/timestamps";
import { calendarApi } from "@features/calendar/calendarApi";
import { calendarLabel } from "@features/calendar/calendarList";
import {
  activityToPlain,
  calendarToPlain,
  eventToPlain,
  categoryToPlain,
  templateToPlain,
  type SerializedCalendar,
} from "@features/calendar/calendarSerializer";

export function useEventsInRange(startDate: string, endDate: string) {
  const { organizationId } = useAuth();

  return useQuery({
    queryKey: ["events-range", organizationId, startDate, endDate],
    queryFn: async () => {
      const response = await calendarApi.getEventsInRange({
        organizationId: organizationId!,
        startDate: isoToTimestamp(startDate),
        endDate: isoToTimestamp(endDate),
      });
      return response.events.map(eventToPlain);
    },
    enabled: !!organizationId && !!startDate && !!endDate,
  });
}

export function eventQueryOptions(
  organizationId: string | null | undefined,
  eventId: string | undefined,
) {
  return queryOptions({
    queryKey: ["event", organizationId, eventId],
    queryFn: async () => {
      const response = await calendarApi.getEvent({
        eventId: eventId!,
        organizationId: organizationId!,
      });
      if (!response.event) throw new Error("Event not found");
      return eventToPlain(response.event);
    },
    enabled: !!organizationId && !!eventId,
  });
}

export function useEvent(eventId: string | undefined) {
  const { organizationId } = useAuth();
  return useQuery({
    ...eventQueryOptions(organizationId, eventId),
    // A day gets another name when its series is saved, and its page goes on with what it shows.
    placeholderData: keepPreviousData,
  });
}

export function useEventTemplates() {
  const { organizationId } = useAuth();

  return useQuery({
    queryKey: ["event-templates", organizationId],
    queryFn: async () => {
      const response = await calendarApi.listEventTemplates({
        organizationId: organizationId!,
      });
      return response.templates.map(templateToPlain);
    },
    enabled: !!organizationId,
  });
}

export function useEventActivities(eventId: string | undefined, enabled = true) {
  const { organizationId } = useAuth();

  return useQuery({
    queryKey: ["event-activities", organizationId, eventId],
    queryFn: async () => {
      const response = await calendarApi.listEventActivities({
        organizationId: organizationId!,
        eventId: eventId!,
        pagination: { page: 1, pageSize: 50 },
      });
      return response.activities.map(activityToPlain);
    },
    enabled: !!organizationId && !!eventId && enabled,
  });
}

export function useCategories() {
  const { organizationId } = useAuth();

  return useQuery({
    queryKey: ["calendar-categories", organizationId],
    queryFn: async () => {
      const response = await calendarApi.listCategories({
        organizationId: organizationId!,
      });
      return response.categories.map(categoryToPlain);
    },
    enabled: !!organizationId,
  });
}

export const calendarsQueryKey = (organizationId: string | null | undefined) => [
  "calendars",
  organizationId,
];

/** The member's calendars in the server's list order. */
export function useCalendars() {
  const { organizationId, user } = useAuth();
  const userId = user?.id;

  return useQuery({
    queryKey: calendarsQueryKey(organizationId),
    queryFn: async ({ signal }) => {
      const calendars: SerializedCalendar[] = [];
      let pageToken = "";
      do {
        throwIfAborted(signal);
        const response = await calendarApi.listCalendars({
          organizationId: organizationId!,
          pageToken,
        });
        calendars.push(...response.calendars.map(calendarToPlain));
        pageToken = response.nextPageToken;
      } while (pageToken);
      return calendars;
    },
    select: useCallback(
      (calendars: SerializedCalendar[]) =>
        calendars.map((calendar) => ({ ...calendar, label: calendarLabel(calendar, userId) })),
      [userId],
    ),
    enabled: !!organizationId,
  });
}

/** What the org policy lets this member do with calendars; the server enforces it regardless. */
export function useCalendarPolicy() {
  const { organizationId } = useAuth();

  return useQuery({
    queryKey: ["calendar-policy", organizationId],
    queryFn: async () => {
      const response = await calendarApi.getCalendarPolicy({ organizationId: organizationId! });
      return { canShareCalendarsOrgWide: response.canShareCalendarsOrgWide };
    },
    enabled: !!organizationId,
  });
}
