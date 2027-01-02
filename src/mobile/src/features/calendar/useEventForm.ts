import { useCallback, useMemo, useState } from "react";
import { Alert } from "react-native";
import { router } from "expo-router";
import { RecurrenceEditScope } from "@uniffy/proto/cal/v1/calendar_pb";
import { getEffectiveTimeZone } from "@core/datetimePrefs";
import { useAuth } from "@core/providers/AuthContext";
import { defaultCalendarFor, writableCalendars } from "@features/calendar/calendarList";
import type {
  EventStatusValue,
  EventTransparencyValue,
  EventVisibilityValue,
  SerializedEvent,
  SerializedRecurrence,
  SerializedTemplate,
} from "@features/calendar/calendarSerializer";
import {
  allDaySpan,
  daysBetween,
  endAfter,
  endAt,
  eventZone,
  firstOccurrenceDate,
  nextHalfHour,
  occurrenceSpan,
  shiftDays,
  spanDays,
  startAt,
  timeInput,
} from "@features/calendar/eventTimes";
import type { EventSpan } from "@features/calendar/eventTimes";
import {
  dayIdAfterSave,
  ruleInScope,
  ruleMovedTo,
  ruleMovedWith,
  sameRule,
} from "@features/calendar/recurrenceRule";
import {
  NO_RULE,
  editedDaysLost,
  questionBefore,
  type RuleChange,
} from "@features/calendar/ruleQuestion";
import { timePatch } from "@features/calendar/timePatch";
import { useCalendars, useEvent } from "@features/calendar/useCalendar";
import {
  useCreateEvent,
  usePreviewRecurrence,
  useUpdateEvent,
} from "@features/calendar/useCalendarMutations";
import { useEditorField } from "@shared/editor/useEditorField";
import { confirmDestructive } from "@shared/lib/confirmDestructive";
import { userFacingError } from "@shared/lib/userFacingError";
import { instantFromZonedWall, zonedDayKey } from "@shared/lib/zonedTime";
import { roleCanManage } from "@shared/permissions/contentRoles";
import { renamePageBelow } from "@shared/navigation/openRoute";

const NEW_EVENT_MIN = 60;
// How far the end goes past the start when a date puts it before it, the same as on the web.
const SHORTEST_MIN = 30;

export type MeetingMode = "none" | "link" | "channel";

export type EventFields = {
  title: string;
  /** Both keep their clock time while the event is all-day, where only their dates count. */
  start: Date;
  end: Date;
  isAllDay: boolean;
  /** Empty until someone picks one, then the default calendar applies. */
  calendarId: string;
  categoryId: string | undefined;
  attendeeIds: string[];
  tagIds: string[];
  roomId: string | null;
  location: string;
  meetingMode: MeetingMode;
  meetingUrl: string;
  channelId: string | null;
  /** The channel was made from this form, so it belongs to the event. */
  channelAutoCreated: boolean;
  /** As chosen while the event began at `repeatsFrom`. The form reads `EventForm.recurrence`. */
  recurrence: SerializedRecurrence | undefined;
  repeatsFrom: Date;
  /** Somebody chose the end of the rule in this form, so it stays when the date moves. */
  endsAsChosen: boolean;
  reminders: number[];
  isFocusTime: boolean;
  status: EventStatusValue;
  visibility: EventVisibilityValue;
  transparency: EventTransparencyValue;
  isOutOfOffice: boolean;
};

export type EventFormParams = {
  eventId?: string;
  /** From a hold on a free hour of the day view. */
  date?: string;
  start?: string;
  end?: string;
  /** Set when one day of a series was opened and the reach of the edit is chosen already. */
  recurrenceEditScope?: string;
  occurrenceDate?: string;
};

function emptyFields({ date, start, end }: EventFormParams): EventFields {
  const soon = nextHalfHour(new Date());
  const dayKey = date || zonedDayKey(soon);
  const from = instantFromZonedWall(dayKey, start || timeInput(soon));
  return {
    title: "",
    start: from,
    end: end ? endAt(from, dayKey, end) : endAfter(from, NEW_EVENT_MIN),
    isAllDay: false,
    calendarId: "",
    categoryId: undefined,
    attendeeIds: [],
    tagIds: [],
    roomId: null,
    location: "",
    meetingMode: "none",
    meetingUrl: "",
    channelId: null,
    channelAutoCreated: false,
    recurrence: undefined,
    repeatsFrom: from,
    endsAsChosen: false,
    reminders: [],
    isFocusTime: false,
    status: "confirmed",
    visibility: "standard",
    transparency: "opaque",
    isOutOfOffice: false,
  };
}

function fieldsOf(
  event: SerializedEvent,
  { start, end }: EventSpan,
  recurrence: SerializedRecurrence | undefined,
): EventFields {
  return {
    title: event.title,
    start,
    end,
    isAllDay: event.isAllDay,
    calendarId: event.calendarId,
    categoryId: event.categoryId || undefined,
    // People are added and removed on the page of the event, where their answers survive. A save
    // of the whole list from here would drop them.
    attendeeIds: [],
    tagIds: event.tags.map((tag) => tag.id),
    roomId: event.roomId ?? null,
    location: event.location,
    meetingMode: event.channelId ? "channel" : event.meetingUrl ? "link" : "none",
    meetingUrl: event.meetingUrl ?? "",
    channelId: event.channelId || null,
    channelAutoCreated: false,
    recurrence,
    repeatsFrom: start,
    endsAsChosen: false,
    reminders: [...event.reminders],
    isFocusTime: event.isFocusTime,
    status: event.status,
    visibility: event.visibility,
    transparency: event.transparency,
    isOutOfOffice: event.isOutOfOffice,
  };
}

function sameSet<Item>(a: readonly Item[], b: readonly Item[]): boolean {
  return a.length === b.length && a.every((item) => b.includes(item));
}

/** `next` when it differs from the stored value. The server leaves an unset field alone. */
function changed<Value>(next: Value, stored: Value): Value | undefined {
  return next === stored ? undefined : next;
}

export function useEventForm(params: EventFormParams) {
  const { eventId, occurrenceDate } = params;
  const scope = params.recurrenceEditScope
    ? (Number(params.recurrenceEditScope) as RecurrenceEditScope)
    : undefined;
  const isEditing = !!eventId;
  const { user, organizationId } = useAuth();
  const calendarsQuery = useCalendars();
  const eventQuery = useEvent(eventId);
  const createEvent = useCreateEvent();
  const updateEvent = useUpdateEvent();
  const previewRecurrence = usePreviewRecurrence();
  const event = eventQuery.data;

  const [fields, setFields] = useState<EventFields>(() => emptyFields(params));
  const patch = useCallback(
    (next: Partial<EventFields>) => setFields((current) => ({ ...current, ...next })),
    [],
  );

  // Only for a new event. The one of an existing event has a page of its own.
  const description = useEditorField(organizationId);

  const [opened, setOpened] = useState<EventSpan>();
  const [openedRule, setOpenedRule] = useState<SerializedRecurrence>();
  if (event && !opened) {
    const span = occurrenceSpan(event, occurrenceDate);
    const rule = ruleInScope(event, scope, occurrenceDate);
    setOpened(span);
    setOpenedRule(rule);
    setFields(fieldsOf(event, span, rule));
  }

  const writable = useMemo(
    () => writableCalendars(calendarsQuery.data ?? []),
    [calendarsQuery.data],
  );
  const calendarId =
    fields.calendarId || defaultCalendarFor(calendarsQuery.data ?? [], user?.id)?.id || "";
  const calendar = calendarsQuery.data?.find((candidate) => candidate.id === calendarId);
  const reachesPartOfSeries =
    scope === RecurrenceEditScope.THIS_EVENT || scope === RecurrenceEditScope.THIS_AND_FOLLOWING;
  // A move changes who can read the series, so it takes the same role as sharing. It moves the
  // whole series, so it never starts from one day of it.
  const canPickCalendar =
    writable.length > 1 &&
    (!isEditing ||
      (!!event &&
        roleCanManage(event.userRole) &&
        !event.recurrenceId &&
        !reachesPartOfSeries &&
        writable.some((candidate) => candidate.id === event.calendarId)));

  const { start, end, isAllDay } = fields;
  const ownZone = { timezone: event?.timezone ?? getEffectiveTimeZone() };
  const zone = eventZone(ownZone);
  const startKey = zonedDayKey(start, zone);
  // One date that moves away from its series leaves the rule of the others alone.
  const movedRule =
    scope === RecurrenceEditScope.THIS_EVENT
      ? fields.recurrence
      : ruleMovedWith(fields.recurrence, ownZone, fields.repeatsFrom, start);
  const recurrence =
    movedRule && fields.endsAsChosen
      ? { ...movedRule, endDate: fields.recurrence?.endDate }
      : movedRule;
  const setRecurrence = (next: SerializedRecurrence | undefined) =>
    patch({
      recurrence: next,
      repeatsFrom: start,
      endsAsChosen: fields.endsAsChosen || next?.endDate !== recurrence?.endDate,
    });
  // Dates that were stored without a time are read in the zone of the event.
  const dayZone = event?.isAllDay && isAllDay ? eventZone(event) : getEffectiveTimeZone();
  const days = isAllDay
    ? spanDays(fields, dayZone)
    : { startKey: zonedDayKey(start), endKey: zonedDayKey(end) };

  const setStartDate = (dayKey: string) => {
    if (!isAllDay) {
      patch(startAt(fields, instantFromZonedWall(dayKey, timeInput(start))));
      return;
    }
    const moved = daysBetween(days.startKey, dayKey);
    patch({ start: shiftDays(start, moved, dayZone), end: shiftDays(end, moved, dayZone) });
  };
  const setStartTime = (time: string) =>
    patch(startAt(fields, instantFromZonedWall(days.startKey, time)));
  const setEndDate = (dayKey: string) => {
    const next = shiftDays(end, daysBetween(days.endKey, dayKey), dayZone);
    const shortest = isAllDay
      ? instantFromZonedWall(dayKey, "23:59", dayZone)
      : endAfter(start, SHORTEST_MIN);
    patch({ end: next > start ? next : shortest });
  };
  const setEndTime = (time: string) => patch({ end: endAt(start, days.endKey, time) });
  const setDuration = (minutes: number) => patch({ end: endAfter(start, minutes) });

  /** What a save writes, and what a room has to be free for. */
  const span =
    isAllDay && !event?.isAllDay ? allDaySpan(days, event && eventZone(event)) : { start, end };

  /** A link and a channel exclude each other, so a switch drops what the other one had. */
  const setMeetingMode = (meetingMode: MeetingMode) =>
    patch({
      meetingMode,
      ...(meetingMode === "link" ? null : { meetingUrl: "" }),
      ...(meetingMode === "channel" ? null : { channelId: null, channelAutoCreated: false }),
    });

  const applyTemplate = (template: SerializedTemplate) => {
    if (template.description) description.editor.open(template.description);
    patch({
      title: template.title,
      ...(template.location ? { location: template.location } : null),
      ...(template.meetingUrl ? { meetingMode: "link", meetingUrl: template.meetingUrl } : null),
      ...(template.categoryId ? { categoryId: template.categoryId } : null),
      ...(template.durationMinutes > 0 ? { end: endAfter(start, template.durationMinutes) } : null),
    });
  };

  const isSaving = previewRecurrence.isPending || createEvent.isPending || updateEvent.isPending;
  const canSave = fields.title.trim().length > 0 && !isSaving && (!isEditing || !!event);

  const ruleSent = isEditing && !sameRule(recurrence, openedRule);
  const ruleChosen = !sameRule(fields.recurrence, openedRule);

  /** What to ask before a save that takes days out of a series. */
  const daysAtRisk = async () => {
    if (!event?.recurrence || !eventId || !opened || !openedRule) return undefined;
    if (!ruleSent || !ruleChosen || scope === RecurrenceEditScope.THIS_EVENT) return undefined;
    const firstKey = firstOccurrenceDate(event);
    const openKey = zonedDayKey(opened.start, zone);
    const change: RuleChange = {
      series: event,
      whole: { rule: event.recurrence, firstKey },
      days: {
        firstKey: scope === RecurrenceEditScope.THIS_AND_FOLLOWING ? openKey : firstKey,
        openKey,
        zone,
      },
      from: openedRule,
      to: ruleMovedTo(recurrence, startKey, openKey, zone),
      moved: daysBetween(openKey, startKey),
    };
    const edited = await editedDaysLost(change, (rule) =>
      previewRecurrence.mutateAsync({ eventId, recurrence: rule }),
    );
    return questionBefore(change, edited);
  };

  const tellFailure = (error: unknown) =>
    Alert.alert("Could not save", userFacingError(error, "The event was not saved."));

  const save = async () => {
    if (!canSave) return;
    try {
      const question = await daysAtRisk();
      if (question) confirmDestructive({ ...question, onConfirm: () => void write() });
      else await write();
    } catch (error) {
      tellFailure(error);
    }
  };

  const write = async () => {
    const url = fields.meetingMode === "link" ? fields.meetingUrl.trim() : "";
    const channelId = (fields.meetingMode === "channel" && fields.channelId) || "";
    const shared = {
      title: fields.title.trim(),
      categoryId: fields.categoryId,
      channelAutoCreated: channelId ? fields.channelAutoCreated : undefined,
    };
    const { reminders, tagIds } = fields;
    try {
      if (event && eventId && opened) {
        const saved = await updateEvent.mutateAsync({
          ...shared,
          ...timePatch({
            stored: event,
            opened,
            next: { start, end, isAllDay },
            wholeSeries: scope === RecurrenceEditScope.ALL_EVENTS,
          }),
          eventId,
          location: fields.location.trim(),
          meetingUrl: changed(url, event.meetingUrl ?? ""),
          channelId: changed(channelId, event.channelId ?? ""),
          calendarId: canPickCalendar ? changed(fields.calendarId, event.calendarId) : undefined,
          recurrenceEditScope: scope,
          occurrenceDate,
          isFocusTime: changed(fields.isFocusTime, event.isFocusTime),
          reminders: sameSet(reminders, event.reminders) ? undefined : reminders,
          // An unset rule means "untouched", so a rule that is gone is sent as NONE.
          recurrence: ruleSent ? (recurrence ?? NO_RULE) : undefined,
          roomId: changed(fields.roomId ?? "", event.roomId ?? ""),
          tagIds: sameSet(
            tagIds,
            event.tags.map((tag) => tag.id),
          )
            ? undefined
            : tagIds,
          status: changed(fields.status, event.status),
          visibility: changed(fields.visibility, event.visibility),
          transparency: changed(fields.transparency, event.transparency),
          isOutOfOffice: changed(fields.isOutOfOffice, event.isOutOfOffice),
        });
        const dayId =
          scope !== undefined &&
          dayIdAfterSave({
            eventId,
            savedId: saved.event?.id ?? eventId,
            scope,
            dayKey: isAllDay ? days.startKey : startKey,
            ruleChosen,
          });
        // The page below shows a day that has another name after the save.
        if (dayId) renamePageBelow("calendar/[id]", dayId);
      } else {
        await createEvent.mutateAsync({
          ...shared,
          startTime: span.start.toISOString(),
          endTime: span.end.toISOString(),
          isAllDay,
          calendarId: calendarId || undefined,
          description: description.editor.getSource().trim() || undefined,
          location: fields.location.trim() || undefined,
          meetingUrl: url || undefined,
          channelId: channelId || undefined,
          timezone: getEffectiveTimeZone(),
          attendees: fields.attendeeIds.map((userId) => ({ userId })),
          tagIds,
          isFocusTime: fields.isFocusTime,
          // Without any the server takes the defaults of the member.
          reminders: reminders.length > 0 ? reminders : undefined,
          recurrence,
          roomId: fields.roomId ?? undefined,
          status: changed(fields.status, "confirmed"),
          visibility: changed(fields.visibility, "standard"),
          transparency: changed(fields.transparency, "opaque"),
          isOutOfOffice: fields.isOutOfOffice,
        });
      }
      router.back();
    } catch (error) {
      tellFailure(error);
    }
  };

  return {
    fields,
    patch,
    days,
    span,
    startKey,
    zone,
    recurrence,
    /** The days of the rule followed the date, which the person did not ask for in words. */
    ruleMoved: !sameRule(recurrence, fields.recurrence),
    setRecurrence,
    setStartDate,
    setStartTime,
    setEndDate,
    setEndTime,
    setDuration,
    setMeetingMode,
    applyTemplate,
    description,
    isEditing,
    event,
    eventQuery,
    calendarsQuery,
    writable,
    calendar,
    canPickCalendar,
    isSaving,
    canSave,
    save,
  };
}

export type EventForm = ReturnType<typeof useEventForm>;
