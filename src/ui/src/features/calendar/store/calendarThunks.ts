import { createAsyncThunk } from "@reduxjs/toolkit";
import { getEffectiveTimeZone } from "@/shared/utils/timezone";
import { calendarApi } from "@/features/calendar/api/calendarApi";
import { downloadIcs } from "@/features/calendar/utils/downloadIcs";
import { masterEventId } from "@/features/calendar/utils/occurrenceIds";
import { editOfSeries, firstOccurrenceDate } from "@/features/calendar/utils/seriesEdit";
import type { RulePreview } from "@/features/calendar/utils/ruleQuestion";
import type { AppDispatch, RootState } from "@/app/store";
import { bulkUpsertTags, tagToPlain } from "@/features/tags";
import type {
  CalendarEvent as ProtoCalendarEvent,
  Category as ProtoCategory,
  Attendee as ProtoAttendee,
  RecurrenceConfig as ProtoRecurrenceConfig,
  LinkedResource as ProtoLinkedResource,
  EventTemplate as ProtoEventTemplate,
  BusyInterval as ProtoBusyInterval,
} from "@uniffy/proto/cal/v1/calendar_pb";
import type {
  CalendarFeed,
  CalendarImportPreview,
  CalendarImportResult,
} from "@/features/calendar/types/interop";
import type {
  FreeBusyData,
  MeetingSuggestion,
  SchedulingBusyInterval,
} from "@/features/calendar/types/scheduling";
import {
  RecurrencePattern as ProtoRecurrencePattern,
  AttendeeStatus as ProtoAttendeeStatus,
  AttendeeRole as ProtoAttendeeRole,
  DayOfWeek as ProtoDayOfWeek,
  ResourceType as ProtoResourceType,
  EventStatus as ProtoEventStatus,
  EventVisibility as ProtoEventVisibility,
  EventTransparency as ProtoEventTransparency,
} from "@uniffy/proto/cal/v1/calendar_pb";
import { AccessMode } from "@uniffy/proto/common/v1/common_pb";
import { create } from "@bufbuild/protobuf";
import { TimestampSchema, type Timestamp } from "@bufbuild/protobuf/wkt";
import type {
  CalendarEvent,
  Category,
  Attendee,
  RecurrenceConfig,
  RecurrenceEditScope,
  LinkedResource,
  RecurrencePattern,
  DayOfWeek,
  ResourceType,
  AttendeeStatus,
  AttendeeRole,
  EventStatus,
  EventVisibility,
  EventTransparency,
  EventTemplate,
  CreateTemplatePayload,
  UpdateTemplatePayload,
  EventActivity,
} from "@/features/calendar/types";
import { RecurrenceEditScope as ProtoRecurrenceEditScope } from "@uniffy/proto/cal/v1/calendar_pb";
import {
  participantFromProto,
  providerFromProto,
} from "@/features/calendar/store/connectionConverters";

export const getOrganizationId = (state: RootState): string => {
  const orgId = state.auth.currentOrganizationId;
  if (!orgId) {
    throw new Error("No organization selected");
  }
  return orgId;
};

export const timestampToIso = (ts: Timestamp | undefined): string => {
  if (!ts) return new Date().toISOString();
  const seconds = typeof ts.seconds === "bigint" ? Number(ts.seconds) : ts.seconds;
  return new Date(seconds * 1000).toISOString();
};

const isoToTimestamp = (iso: string): Timestamp => {
  const date = new Date(iso);
  return create(TimestampSchema, {
    seconds: BigInt(Math.floor(date.getTime() / 1000)),
    nanos: 0,
  });
};

const RECURRENCE_FROM_PROTO: Record<ProtoRecurrencePattern, RecurrencePattern> = {
  [ProtoRecurrencePattern.UNSPECIFIED]: "none",
  [ProtoRecurrencePattern.NONE]: "none",
  [ProtoRecurrencePattern.DAILY]: "daily",
  [ProtoRecurrencePattern.WEEKLY]: "weekly",
  [ProtoRecurrencePattern.BIWEEKLY]: "biweekly",
  [ProtoRecurrencePattern.MONTHLY]: "monthly",
  [ProtoRecurrencePattern.YEARLY]: "yearly",
};

const RECURRENCE_TO_PROTO: Record<RecurrencePattern, ProtoRecurrencePattern> = {
  none: ProtoRecurrencePattern.NONE,
  daily: ProtoRecurrencePattern.DAILY,
  weekly: ProtoRecurrencePattern.WEEKLY,
  biweekly: ProtoRecurrencePattern.BIWEEKLY,
  monthly: ProtoRecurrencePattern.MONTHLY,
  yearly: ProtoRecurrencePattern.YEARLY,
};

const DAY_OF_WEEK_FROM_PROTO: Record<ProtoDayOfWeek, DayOfWeek> = {
  [ProtoDayOfWeek.UNSPECIFIED]: "monday",
  [ProtoDayOfWeek.MONDAY]: "monday",
  [ProtoDayOfWeek.TUESDAY]: "tuesday",
  [ProtoDayOfWeek.WEDNESDAY]: "wednesday",
  [ProtoDayOfWeek.THURSDAY]: "thursday",
  [ProtoDayOfWeek.FRIDAY]: "friday",
  [ProtoDayOfWeek.SATURDAY]: "saturday",
  [ProtoDayOfWeek.SUNDAY]: "sunday",
};

const DAY_OF_WEEK_TO_PROTO: Record<DayOfWeek, ProtoDayOfWeek> = {
  monday: ProtoDayOfWeek.MONDAY,
  tuesday: ProtoDayOfWeek.TUESDAY,
  wednesday: ProtoDayOfWeek.WEDNESDAY,
  thursday: ProtoDayOfWeek.THURSDAY,
  friday: ProtoDayOfWeek.FRIDAY,
  saturday: ProtoDayOfWeek.SATURDAY,
  sunday: ProtoDayOfWeek.SUNDAY,
};

const recurrenceToProto = (rule: RecurrenceConfig) => ({
  pattern: RECURRENCE_TO_PROTO[rule.pattern],
  interval: rule.interval || 1,
  daysOfWeek: rule.daysOfWeek?.map((day) => DAY_OF_WEEK_TO_PROTO[day]),
  dayOfMonth: rule.dayOfMonth,
  endDate: rule.endDate ? isoToTimestamp(rule.endDate) : undefined,
  maxOccurrences: rule.maxOccurrences,
});

const ATTENDEE_STATUS_FROM_PROTO: Record<ProtoAttendeeStatus, AttendeeStatus> = {
  [ProtoAttendeeStatus.UNSPECIFIED]: "pending",
  [ProtoAttendeeStatus.PENDING]: "pending",
  [ProtoAttendeeStatus.ACCEPTED]: "accepted",
  [ProtoAttendeeStatus.TENTATIVE]: "tentative",
  [ProtoAttendeeStatus.DECLINED]: "declined",
};

const ATTENDEE_STATUS_TO_PROTO: Record<AttendeeStatus, ProtoAttendeeStatus> = {
  pending: ProtoAttendeeStatus.PENDING,
  accepted: ProtoAttendeeStatus.ACCEPTED,
  tentative: ProtoAttendeeStatus.TENTATIVE,
  declined: ProtoAttendeeStatus.DECLINED,
};

const ATTENDEE_ROLE_FROM_PROTO: Record<ProtoAttendeeRole, AttendeeRole> = {
  [ProtoAttendeeRole.UNSPECIFIED]: "required",
  [ProtoAttendeeRole.ORGANIZER]: "organizer",
  [ProtoAttendeeRole.REQUIRED]: "required",
  [ProtoAttendeeRole.OPTIONAL]: "optional",
};

const ATTENDEE_ROLE_TO_PROTO: Record<AttendeeRole, ProtoAttendeeRole> = {
  organizer: ProtoAttendeeRole.ORGANIZER,
  required: ProtoAttendeeRole.REQUIRED,
  optional: ProtoAttendeeRole.OPTIONAL,
};

const RESOURCE_TYPE_FROM_PROTO: Record<ProtoResourceType, ResourceType> = {
  [ProtoResourceType.UNSPECIFIED]: "note",
  [ProtoResourceType.NOTE]: "note",
  [ProtoResourceType.FILE]: "file",
  [ProtoResourceType.CHAT]: "chat",
};

const EVENT_STATUS_FROM_PROTO: Record<ProtoEventStatus, EventStatus> = {
  [ProtoEventStatus.UNSPECIFIED]: "confirmed",
  [ProtoEventStatus.CONFIRMED]: "confirmed",
  [ProtoEventStatus.TENTATIVE]: "tentative",
  [ProtoEventStatus.CANCELLED]: "cancelled",
};

const EVENT_STATUS_TO_PROTO: Record<EventStatus, ProtoEventStatus> = {
  confirmed: ProtoEventStatus.CONFIRMED,
  tentative: ProtoEventStatus.TENTATIVE,
  cancelled: ProtoEventStatus.CANCELLED,
};

const EVENT_VISIBILITY_FROM_PROTO: Record<ProtoEventVisibility, EventVisibility> = {
  [ProtoEventVisibility.UNSPECIFIED]: "standard",
  [ProtoEventVisibility.STANDARD]: "standard",
  [ProtoEventVisibility.PRIVATE]: "private",
};

const EVENT_VISIBILITY_TO_PROTO: Record<EventVisibility, ProtoEventVisibility> = {
  standard: ProtoEventVisibility.STANDARD,
  private: ProtoEventVisibility.PRIVATE,
};

const EVENT_TRANSPARENCY_FROM_PROTO: Record<ProtoEventTransparency, EventTransparency> = {
  [ProtoEventTransparency.UNSPECIFIED]: "opaque",
  [ProtoEventTransparency.OPAQUE]: "opaque",
  [ProtoEventTransparency.TRANSPARENT]: "transparent",
};

const EVENT_TRANSPARENCY_TO_PROTO: Record<EventTransparency, ProtoEventTransparency> = {
  opaque: ProtoEventTransparency.OPAQUE,
  transparent: ProtoEventTransparency.TRANSPARENT,
};

const EDIT_SCOPE_TO_PROTO: Record<RecurrenceEditScope, ProtoRecurrenceEditScope> = {
  this_event: ProtoRecurrenceEditScope.THIS_EVENT,
  all_events: ProtoRecurrenceEditScope.ALL_EVENTS,
  this_and_following: ProtoRecurrenceEditScope.THIS_AND_FOLLOWING,
};

const attendeeFromProto = (proto: ProtoAttendee): Attendee => ({
  id: proto.id,
  name: proto.name,
  email: proto.email,
  avatarUrl: proto.avatarUrl || undefined,
  initials: proto.initials,
  status: ATTENDEE_STATUS_FROM_PROTO[proto.status] || "pending",
  role: ATTENDEE_ROLE_FROM_PROTO[proto.role] || "required",
  timezone: proto.timezone || undefined,
  invitedViaGroupId: proto.invitedViaGroupId || undefined,
});

const linkedResourceFromProto = (proto: ProtoLinkedResource): LinkedResource => ({
  id: proto.id,
  type: RESOURCE_TYPE_FROM_PROTO[proto.type] || "note",
  name: proto.name,
  url: proto.url || undefined,
});

const recurrenceConfigFromProto = (
  proto: ProtoRecurrenceConfig | undefined,
): RecurrenceConfig | undefined => {
  if (!proto) return undefined;

  return {
    pattern: RECURRENCE_FROM_PROTO[proto.pattern] || "none",
    interval: proto.interval || 1,
    daysOfWeek: proto.daysOfWeek?.map((d) => DAY_OF_WEEK_FROM_PROTO[d] || "monday"),
    dayOfMonth: proto.dayOfMonth || undefined,
    endDate: proto.endDate ? timestampToIso(proto.endDate) : undefined,
    maxOccurrences: proto.maxOccurrences || undefined,
  };
};

const eventFromProto = (proto: ProtoCalendarEvent): CalendarEvent => ({
  id: proto.id,
  organizationId: proto.organizationId,
  title: proto.title,
  description: proto.description,
  startTime: timestampToIso(proto.startTime),
  endTime: timestampToIso(proto.endTime),
  isAllDay: proto.isAllDay,
  timezone: proto.timezone,
  location: proto.location,
  meetingUrl: proto.meetingUrl || undefined,
  channelId: proto.channelId || undefined,
  channelAutoCreated: proto.channelAutoCreated || undefined,
  calendarId: proto.calendarId,
  categoryId: proto.categoryId || "",
  organizerId: proto.organizerId,
  attendees: proto.attendees.map(attendeeFromProto),
  recurrence: recurrenceConfigFromProto(proto.recurrence),
  isFocusTime: proto.isFocusTime,
  tagIds: proto.tags.map((tag) => tag.id),
  linkedResources: proto.linkedResources.map(linkedResourceFromProto),
  createdAt: timestampToIso(proto.createdAt),
  updatedAt: timestampToIso(proto.updatedAt),
  reminders: [...(proto.reminders || [])],
  isRecurring: proto.isRecurring || false,
  recurrenceId: proto.recurrenceId || undefined,
  occurrenceDate: proto.occurrenceDate || undefined,
  roomId: proto.roomId || undefined,
  roomName: proto.roomName || undefined,
  roomLocation: proto.roomLocation || undefined,
  roomCapacity: proto.roomCapacity || undefined,
  roomAmenities: proto.roomAmenities?.length ? [...proto.roomAmenities] : undefined,
  userRole: proto.userRole,
  status: EVENT_STATUS_FROM_PROTO[proto.status] || "confirmed",
  visibility: EVENT_VISIBILITY_FROM_PROTO[proto.visibility] || "standard",
  transparency: EVENT_TRANSPARENCY_FROM_PROTO[proto.transparency] || "opaque",
  isOutOfOffice: proto.isOutOfOffice,
  detailsHidden: proto.detailsHidden,
  participants: proto.participants.length
    ? proto.participants.map(participantFromProto)
    : undefined,
  providerEditHint: providerFromProto(proto.providerEditHint) ?? undefined,
  isMirroredOccurrence: proto.isMirroredOccurrence || undefined,
});

/** Push hydrated tag rows into tags-slice cache so chips render without a follow-up RPC. */
const hydrateEventTags = (proto: ProtoCalendarEvent, dispatch: (action: unknown) => void): void => {
  if (!proto.tags.length) return;
  dispatch(bulkUpsertTags(proto.tags.map(tagToPlain)));
};

const categoryFromProto = (proto: ProtoCategory): Category => ({
  id: proto.id,
  organizationId: proto.organizationId,
  name: proto.name,
  color: proto.color,
  icon: proto.icon || undefined,
  isDefault: proto.isDefault,
  sortOrder: proto.sortOrder,
  createdAt: timestampToIso(proto.createdAt),
  updatedAt: timestampToIso(proto.updatedAt),
});

const templateFromProto = (proto: ProtoEventTemplate): EventTemplate => ({
  id: proto.id,
  organizationId: proto.organizationId,
  title: proto.title,
  description: proto.description,
  durationMinutes: proto.durationMinutes,
  location: proto.location || "",
  meetingUrl: proto.meetingUrl,
  categoryId: proto.categoryId,
  tags: proto.tags,
  visibility: proto.accessMode,
  createdBy: proto.createdBy,
  createdAt: timestampToIso(proto.createdAt),
  updatedAt: timestampToIso(proto.updatedAt),
});

export const fetchEventsInRange = createAsyncThunk<
  CalendarEvent[],
  { startDate: string; endDate: string; calendarIds?: string[] },
  { state: RootState; rejectValue: string }
>("calendar/fetchEventsInRange", async (params, { dispatch, getState, rejectWithValue }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await calendarApi.getEventsInRange({
      organizationId,
      startDate: isoToTimestamp(params.startDate),
      endDate: isoToTimestamp(params.endDate),
      calendarIds: params.calendarIds || [],
    });
    const upserts = response.events.flatMap((proto) => proto.tags).map(tagToPlain);
    if (upserts.length > 0) {
      dispatch(bulkUpsertTags(upserts));
    }
    return response.events.map(eventFromProto);
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to fetch events");
  }
});

// The grid renders occurrences the server expands, so anything that changes a
// series has to re-read the window around the month in view rather than patch
// a single entity.
export const refreshVisibleRange = async (state: RootState, dispatch: AppDispatch) => {
  const inView = new Date(state.calendarUi.currentDate);
  await dispatch(
    fetchEventsInRange({
      startDate: new Date(inView.getFullYear(), inView.getMonth() - 1, 1).toISOString(),
      endDate: new Date(inView.getFullYear(), inView.getMonth() + 2, 0).toISOString(),
    }),
  );
};

export const fetchEvent = createAsyncThunk<
  CalendarEvent,
  string,
  { state: RootState; rejectValue: string }
>("calendar/fetchEvent", async (eventId, { dispatch, getState, rejectWithValue }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await calendarApi.getEvent({
      eventId,
      organizationId,
    });
    if (!response.event) {
      return rejectWithValue("Event not found");
    }
    hydrateEventTags(response.event, dispatch);
    return eventFromProto(response.event);
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to fetch event");
  }
});

export const createEvent = createAsyncThunk<
  CalendarEvent,
  {
    title: string;
    description?: string;
    startTime: string;
    endTime: string;
    isAllDay?: boolean;
    timezone?: string;
    location?: string;
    meetingUrl?: string;
    channelId?: string;
    channelAutoCreated?: boolean;
    calendarId: string;
    categoryId?: string;
    attendeeIds?: string[];
    attendees?: { userId: string; role: AttendeeRole }[];
    recurrence?: RecurrenceConfig;
    isFocusTime?: boolean;
    tagIds?: string[];
    reminders?: number[];
    /** Create without reminders; otherwise an empty list means the member's defaults. */
    noReminders?: boolean;
    roomId?: string;
    status?: EventStatus;
    visibility?: EventVisibility;
    transparency?: EventTransparency;
    isOutOfOffice?: boolean;
  },
  { state: RootState; rejectValue: string; dispatch: typeof import("@/app/store").store.dispatch }
>("calendar/createEvent", async (params, { getState, rejectWithValue, dispatch }) => {
  try {
    const organizationId = getOrganizationId(getState());

    const recurrence = params.recurrence;
    const isRecurring = recurrence && recurrence.pattern !== "none";

    const response = await calendarApi.createEvent({
      organizationId,
      title: params.title,
      description: params.description || "",
      startTime: isoToTimestamp(params.startTime),
      endTime: isoToTimestamp(params.endTime),
      isAllDay: params.isAllDay || false,
      timezone: params.timezone || getEffectiveTimeZone(),
      location: params.location || "",
      meetingUrl: params.meetingUrl,
      calendarId: params.calendarId,
      categoryId: params.categoryId,
      attendeeIds: params.attendeeIds || [],
      attendees: (params.attendees || []).map((a) => ({
        userId: a.userId,
        role: ATTENDEE_ROLE_TO_PROTO[a.role],
      })),
      recurrence: isRecurring ? recurrenceToProto(recurrence) : undefined,
      isFocusTime: params.isFocusTime || false,
      tagIds: params.tagIds || [],
      reminders: params.reminders || [],
      noReminders: params.noReminders ?? false,
      roomId: params.roomId || undefined,
      channelId: params.channelId,
      channelAutoCreated: params.channelAutoCreated,
      status: params.status ? EVENT_STATUS_TO_PROTO[params.status] : undefined,
      visibility: params.visibility ? EVENT_VISIBILITY_TO_PROTO[params.visibility] : undefined,
      transparency: params.transparency
        ? EVENT_TRANSPARENCY_TO_PROTO[params.transparency]
        : undefined,
      isOutOfOffice: params.isOutOfOffice || false,
    });

    if (!response.event) {
      return rejectWithValue("Failed to create event");
    }
    hydrateEventTags(response.event, dispatch);
    const created = eventFromProto(response.event);

    if (isRecurring) {
      await refreshVisibleRange(getState(), dispatch);
    }

    return created;
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to create event");
  }
});

interface UpdateEventParams {
  eventId: string;
  title?: string;
  description?: string;
  baseDescription?: string;
  startTime?: string;
  endTime?: string;
  isAllDay?: boolean;
  timezone?: string;
  location?: string;
  meetingUrl?: string;
  channelId?: string;
  channelAutoCreated?: boolean;
  calendarId?: string;
  categoryId?: string;
  attendeeIds?: string[];
  recurrence?: RecurrenceConfig;
  isFocusTime?: boolean;
  tagIds?: string[];
  reminders?: number[];
  recurrenceEditScope?: RecurrenceEditScope;
  /** The day of the series that `startTime` and `endTime` belong to, whatever the scope. */
  occurrenceDate?: string;
  roomId?: string;
  status?: EventStatus;
  visibility?: EventVisibility;
  transparency?: EventTransparency;
  isOutOfOffice?: boolean;
}

/** The grid may not hold the first event of a series, so it is read from the server. */
async function readSeries(organizationId: string, eventId: string): Promise<CalendarEvent> {
  const { event } = await calendarApi.getEvent({
    eventId: masterEventId(eventId),
    organizationId,
  });
  if (!event) throw new Error("Event not found");
  return eventFromProto(event);
}

export const fetchFirstDay = createAsyncThunk<
  string,
  string,
  { state: RootState; rejectValue: string }
>("calendar/fetchFirstDay", async (eventId, { getState, rejectWithValue }) => {
  try {
    return firstOccurrenceDate(await readSeries(getOrganizationId(getState()), eventId));
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to fetch event");
  }
});

/** What the server would do to the days of a series under another rule. */
export const previewRecurrence = createAsyncThunk<
  RulePreview,
  { eventId: string; recurrence: RecurrenceConfig },
  { state: RootState; rejectValue: string }
>("calendar/previewRecurrence", async ({ eventId, recurrence }, { getState, rejectWithValue }) => {
  try {
    const { firstStartTime, removedStartTimes } = await calendarApi.previewRecurrence({
      eventId: masterEventId(eventId),
      organizationId: getOrganizationId(getState()),
      recurrence: recurrenceToProto(recurrence),
    });
    return {
      firstStart: timestampToIso(firstStartTime),
      removedStarts: removedStartTimes.map(timestampToIso),
    };
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to check the rule");
  }
});

async function onSeries(
  organizationId: string,
  params: UpdateEventParams,
): Promise<UpdateEventParams> {
  const { recurrenceEditScope: scope, startTime, endTime } = params;
  if (!scope || scope === "this_event" || (!startTime && !endTime)) return params;
  return editOfSeries(await readSeries(organizationId, params.eventId), params);
}

export const updateEvent = createAsyncThunk<
  CalendarEvent,
  UpdateEventParams,
  { state: RootState; rejectValue: string; dispatch: typeof import("@/app/store").store.dispatch }
>("calendar/updateEvent", async (edit, { getState, rejectWithValue, dispatch }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const params = await onSeries(organizationId, edit);

    const response = await calendarApi.updateEvent({
      eventId: params.eventId,
      organizationId,
      title: params.title,
      description: params.description,
      baseDescription: params.baseDescription,
      startTime: params.startTime ? isoToTimestamp(params.startTime) : undefined,
      endTime: params.endTime ? isoToTimestamp(params.endTime) : undefined,
      isAllDay: params.isAllDay,
      timezone: params.timezone,
      location: params.location,
      meetingUrl: params.meetingUrl,
      calendarId: params.calendarId,
      categoryId: params.categoryId,
      attendeeIds: params.attendeeIds,
      recurrence: params.recurrence && recurrenceToProto(params.recurrence),
      isFocusTime: params.isFocusTime,
      tagIds: params.tagIds !== undefined ? { ids: params.tagIds } : undefined,
      reminders: params.reminders,
      clearReminders: params.reminders !== undefined && params.reminders.length === 0,
      recurrenceEditScope: params.recurrenceEditScope
        ? EDIT_SCOPE_TO_PROTO[params.recurrenceEditScope]
        : undefined,
      occurrenceDate: params.occurrenceDate,
      roomId: params.roomId,
      channelId: params.channelId,
      channelAutoCreated: params.channelAutoCreated,
      status: params.status ? EVENT_STATUS_TO_PROTO[params.status] : undefined,
      visibility: params.visibility ? EVENT_VISIBILITY_TO_PROTO[params.visibility] : undefined,
      transparency: params.transparency
        ? EVENT_TRANSPARENCY_TO_PROTO[params.transparency]
        : undefined,
      isOutOfOffice: params.isOutOfOffice,
    });

    if (!response.event) {
      return rejectWithValue("Failed to update event");
    }
    hydrateEventTags(response.event, dispatch);
    const updated = eventFromProto(response.event);

    // A rule and a calendar move change more days than the one in the answer, so redraw the range.
    if (params.recurrenceEditScope || params.recurrence || params.calendarId !== undefined) {
      await refreshVisibleRange(getState(), dispatch);
    }

    dispatch(fetchEventActivities(params.eventId));

    return updated;
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to update event");
  }
});

export const deleteEvent = createAsyncThunk<
  { eventId: string },
  { eventId: string; recurrenceEditScope?: RecurrenceEditScope; occurrenceDate?: string },
  { state: RootState; rejectValue: string; dispatch: typeof import("@/app/store").store.dispatch }
>("calendar/deleteEvent", async (params, { getState, rejectWithValue, dispatch }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await calendarApi.deleteEvent({
      eventId: params.eventId,
      organizationId,
      recurrenceEditScope: params.recurrenceEditScope
        ? EDIT_SCOPE_TO_PROTO[params.recurrenceEditScope]
        : undefined,
      occurrenceDate: params.occurrenceDate,
    });
    if (!response.success) {
      return rejectWithValue("Failed to delete event");
    }

    if (params.recurrenceEditScope) {
      await refreshVisibleRange(getState(), dispatch);
    }

    return { eventId: params.eventId };
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to delete event");
  }
});

export const fetchCategories = createAsyncThunk<
  Category[],
  void,
  { state: RootState; rejectValue: string }
>("calendar/fetchCategories", async (_, { getState, rejectWithValue }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await calendarApi.listCategories({
      organizationId,
    });
    return response.categories.map(categoryFromProto);
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to fetch categories");
  }
});

export const createCategory = createAsyncThunk<
  Category,
  {
    name: string;
    color: string;
    icon?: string;
  },
  { state: RootState; rejectValue: string }
>("calendar/createCategory", async (params, { getState, rejectWithValue }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await calendarApi.createCategory({
      organizationId,
      name: params.name,
      color: params.color,
      icon: params.icon,
    });
    if (!response.category) {
      return rejectWithValue("Failed to create category");
    }
    return categoryFromProto(response.category);
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to create category");
  }
});

export const updateCategory = createAsyncThunk<
  Category,
  {
    categoryId: string;
    name?: string;
    color?: string;
    icon?: string;
    sortOrder?: number;
  },
  { state: RootState; rejectValue: string }
>("calendar/updateCategory", async (params, { getState, rejectWithValue }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await calendarApi.updateCategory({
      categoryId: params.categoryId,
      organizationId,
      name: params.name,
      color: params.color,
      icon: params.icon,
      sortOrder: params.sortOrder,
    });
    if (!response.category) {
      return rejectWithValue("Failed to update category");
    }
    return categoryFromProto(response.category);
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to update category");
  }
});

export const deleteCategory = createAsyncThunk<
  { categoryId: string },
  string,
  { state: RootState; rejectValue: string }
>("calendar/deleteCategory", async (categoryId, { getState, rejectWithValue }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await calendarApi.deleteCategory({
      categoryId,
      organizationId,
    });
    if (!response.success) {
      return rejectWithValue("Failed to delete category");
    }
    return { categoryId };
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to delete category");
  }
});

export const updateAttendeeStatus = createAsyncThunk<
  { eventId: string; userId: string; status: AttendeeStatus },
  { eventId: string; status: AttendeeStatus },
  { state: RootState; rejectValue: string }
>("calendar/updateAttendeeStatus", async (params, { getState, rejectWithValue, dispatch }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const userId = getState().auth.user?.id;
    if (!userId) {
      return rejectWithValue("No user logged in");
    }

    const response = await calendarApi.updateAttendeeStatus({
      eventId: params.eventId,
      organizationId,
      status: ATTENDEE_STATUS_TO_PROTO[params.status],
    });

    if (!response.success) {
      return rejectWithValue("Failed to update attendee status");
    }

    // Ensure full event lands in the store (notification accept may target an unloaded event).
    dispatch(fetchEvent(params.eventId));
    dispatch(fetchEventActivities(params.eventId));

    return {
      eventId: params.eventId,
      userId,
      status: params.status,
    };
  } catch (error) {
    return rejectWithValue(
      error instanceof Error ? error.message : "Failed to update attendee status",
    );
  }
});

export const addAttendees = createAsyncThunk<
  CalendarEvent,
  { eventId: string; userIds: string[]; role?: AttendeeRole },
  { state: RootState; rejectValue: string }
>("calendar/addAttendees", async (params, { dispatch, getState, rejectWithValue }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await calendarApi.addAttendees({
      eventId: params.eventId,
      organizationId,
      userIds: params.userIds,
      role: ATTENDEE_ROLE_TO_PROTO[params.role || "required"],
    });
    if (!response.event) {
      return rejectWithValue("Failed to add attendees");
    }
    hydrateEventTags(response.event, dispatch);
    return eventFromProto(response.event);
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to add attendees");
  }
});

export const removeAttendees = createAsyncThunk<
  CalendarEvent,
  { eventId: string; userIds: string[] },
  { state: RootState; rejectValue: string }
>("calendar/removeAttendees", async (params, { dispatch, getState, rejectWithValue }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await calendarApi.removeAttendees({
      eventId: params.eventId,
      organizationId,
      userIds: params.userIds,
    });
    if (!response.event) {
      return rejectWithValue("Failed to remove attendees");
    }
    hydrateEventTags(response.event, dispatch);
    return eventFromProto(response.event);
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to remove attendees");
  }
});

export const createEventTemplate = createAsyncThunk<
  EventTemplate,
  CreateTemplatePayload,
  { state: RootState; rejectValue: string }
>("calendar/createTemplate", async (params, { getState, rejectWithValue }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await calendarApi.createEventTemplate({
      organizationId,
      title: params.title,
      description: params.description,
      durationMinutes: params.durationMinutes,
      location: params.location,
      meetingUrl: params.meetingUrl,
      categoryId: params.categoryId,
      tags: params.tags,
      accessMode: params.visibility ?? AccessMode.OWNER_ONLY,
    });
    if (!response.template) {
      return rejectWithValue("Failed to create template");
    }
    return templateFromProto(response.template);
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to create template");
  }
});

export const getEventTemplate = createAsyncThunk<
  EventTemplate,
  string,
  { state: RootState; rejectValue: string }
>("calendar/getTemplate", async (templateId, { getState, rejectWithValue }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await calendarApi.getEventTemplate({
      templateId,
      organizationId,
    });
    if (!response.template) {
      return rejectWithValue("Failed to get template");
    }
    return templateFromProto(response.template);
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to get template");
  }
});

export const updateEventTemplate = createAsyncThunk<
  EventTemplate,
  UpdateTemplatePayload,
  { state: RootState; rejectValue: string }
>("calendar/updateTemplate", async (params, { getState, rejectWithValue }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await calendarApi.updateEventTemplate({
      templateId: params.id,
      organizationId,
      title: params.title,
      description: params.description,
      durationMinutes: params.durationMinutes,
      location: params.location,
      meetingUrl: params.meetingUrl,
      categoryId: params.categoryId,
      tags: params.tags,
      accessMode: params.visibility,
    });
    if (!response.template) {
      return rejectWithValue("Failed to update template");
    }
    return templateFromProto(response.template);
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to update template");
  }
});

export const deleteEventTemplate = createAsyncThunk<
  string,
  string,
  { state: RootState; rejectValue: string }
>("calendar/deleteTemplate", async (templateId, { getState, rejectWithValue }) => {
  try {
    const organizationId = getOrganizationId(getState());
    await calendarApi.deleteEventTemplate({
      templateId,
      organizationId,
    });
    return templateId;
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to delete template");
  }
});

export const listEventTemplates = createAsyncThunk<
  EventTemplate[],
  void,
  { state: RootState; rejectValue: string }
>("calendar/listTemplates", async (_, { getState, rejectWithValue }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await calendarApi.listEventTemplates({
      organizationId,
    });
    return (response.templates || []).map(templateFromProto);
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to list templates");
  }
});

export const fetchEventActivities = createAsyncThunk<
  { eventId: string; activities: EventActivity[] },
  string,
  { state: RootState; rejectValue: string }
>("calendar/fetchEventActivities", async (eventId, { getState, rejectWithValue }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const activities = await calendarApi.listEventActivities({
      eventId,
      organizationId,
    });
    return { eventId, activities };
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to fetch activity");
  }
});

const busyIntervalFromProto = (proto: ProtoBusyInterval): SchedulingBusyInterval => ({
  start: timestampToIso(proto.startTime),
  end: timestampToIso(proto.endTime),
  isOutOfOffice: proto.isOutOfOffice,
});

export interface FreeBusyParams {
  userIds: string[];
  windowStart: string;
  windowEnd: string;
  roomId?: string;
}

export const freeBusyKey = (params: FreeBusyParams): string =>
  [params.userIds.join(","), params.windowStart, params.windowEnd, params.roomId ?? ""].join("|");

export const fetchFreeBusy = createAsyncThunk<
  { key: string; data: FreeBusyData },
  FreeBusyParams,
  { state: RootState; rejectValue: string }
>("calendar/fetchFreeBusy", async (params, { getState, rejectWithValue }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await calendarApi.getFreeBusy({
      organizationId,
      userIds: params.userIds,
      windowStart: isoToTimestamp(params.windowStart),
      windowEnd: isoToTimestamp(params.windowEnd),
      roomId: params.roomId,
    });
    return {
      key: freeBusyKey(params),
      data: {
        users: response.users.map((user) => ({
          userId: user.userId,
          intervals: user.intervals.map(busyIntervalFromProto),
          timezone: user.timezone,
          workdayStart: user.workdayStart,
          workdayEnd: user.workdayEnd,
          workdays: [...user.workdays],
        })),
        roomBusy: response.roomBusy.map(busyIntervalFromProto),
      },
    };
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to fetch free/busy");
  }
});

export interface SuggestTimesParams {
  requiredUserIds: string[];
  optionalUserIds: string[];
  windowStart: string;
  windowEnd: string;
  durationMinutes: number;
  roomId?: string;
  maxResults?: number;
}

export const fetchMeetingSuggestions = createAsyncThunk<
  MeetingSuggestion[],
  SuggestTimesParams,
  { state: RootState; rejectValue: string }
>("calendar/fetchMeetingSuggestions", async (params, { getState, rejectWithValue }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await calendarApi.suggestMeetingTimes({
      organizationId,
      requiredUserIds: params.requiredUserIds,
      optionalUserIds: params.optionalUserIds,
      windowStart: isoToTimestamp(params.windowStart),
      windowEnd: isoToTimestamp(params.windowEnd),
      durationMinutes: params.durationMinutes,
      roomId: params.roomId,
      maxResults: params.maxResults ?? 5,
    });
    return response.suggestions.map((s) => ({
      start: timestampToIso(s.startTime),
      end: timestampToIso(s.endTime),
      unavailableOptionalUserIds: [...s.unavailableOptionalUserIds],
    }));
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to suggest times");
  }
});

export const updateAttendeeRole = createAsyncThunk<
  { eventId: string; userId: string; role: AttendeeRole },
  { eventId: string; userId: string; role: AttendeeRole },
  { state: RootState; rejectValue: string }
>("calendar/updateAttendeeRole", async (params, { getState, rejectWithValue }) => {
  try {
    const organizationId = getOrganizationId(getState());
    await calendarApi.updateAttendeeRole({
      eventId: params.eventId,
      organizationId,
      userId: params.userId,
      role: ATTENDEE_ROLE_TO_PROTO[params.role],
    });
    return params;
  } catch (error) {
    return rejectWithValue(
      error instanceof Error ? error.message : "Failed to update attendee role",
    );
  }
});

export const exportEvent = createAsyncThunk<
  void,
  string,
  { state: RootState; rejectValue: string }
>("calendar/exportEvent", async (eventId, { getState, rejectWithValue }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await calendarApi.exportEvent({ eventId, organizationId });
    downloadIcs(response.content, response.filename);
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to export event");
  }
});

export const exportCalendar = createAsyncThunk<
  number,
  { calendarId?: string; startDate?: string; endDate?: string } | undefined,
  { state: RootState; rejectValue: string }
>("calendar/exportCalendar", async (params, { getState, rejectWithValue }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await calendarApi.exportCalendar({
      organizationId,
      calendarId: params?.calendarId ?? "",
      ...(params?.startDate ? { startTime: isoToTimestamp(params.startDate) } : {}),
      ...(params?.endDate ? { endTime: isoToTimestamp(params.endDate) } : {}),
    });
    downloadIcs(response.content, response.filename);
    return response.eventCount;
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to export calendar");
  }
});

export const previewCalendarImport = createAsyncThunk<
  CalendarImportPreview,
  { content: Uint8Array; calendarId?: string },
  { state: RootState; rejectValue: string }
>("calendar/previewCalendarImport", async (params, { getState, rejectWithValue }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await calendarApi.previewCalendarImport({
      organizationId,
      calendarId: params.calendarId ?? "",
      content: params.content,
    });
    return {
      creatable: response.creatable.map((entry) => ({
        title: entry.title,
        startTime: timestampToIso(entry.startTime),
        endTime: timestampToIso(entry.endTime),
        isAllDay: entry.isAllDay,
        repeats: entry.repeats,
      })),
      duplicateCount: response.duplicateCount,
      skipped: response.skipped.map((entry) => ({ label: entry.label, reason: entry.reason })),
    };
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to read the file");
  }
});

export const applyCalendarImport = createAsyncThunk<
  CalendarImportResult,
  { content: Uint8Array; calendarId?: string },
  { state: RootState; rejectValue: string; dispatch: AppDispatch }
>("calendar/applyCalendarImport", async (params, { getState, rejectWithValue, dispatch }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await calendarApi.applyCalendarImport({
      organizationId,
      calendarId: params.calendarId ?? "",
      content: params.content,
    });
    if (response.createdCount > 0) {
      await refreshVisibleRange(getState(), dispatch);
    }
    return {
      createdCount: response.createdCount,
      duplicateCount: response.duplicateCount,
      skipped: response.skipped.map((entry) => ({ label: entry.label, reason: entry.reason })),
    };
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to import the file");
  }
});

export const fetchCalendarFeed = createAsyncThunk<
  CalendarFeed,
  string | undefined,
  { state: RootState; rejectValue: string }
>("calendar/fetchCalendarFeed", async (calendarId, { getState, rejectWithValue }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await calendarApi.getCalendarFeedUrl({
      organizationId,
      calendarId: calendarId ?? "",
    });
    return {
      url: response.url,
      createdAt: response.createdAt ? timestampToIso(response.createdAt) : null,
      lastUsedAt: response.lastUsedAt ? timestampToIso(response.lastUsedAt) : null,
    };
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to load the feed");
  }
});

export const regenerateCalendarFeed = createAsyncThunk<
  CalendarFeed,
  string | undefined,
  { state: RootState; rejectValue: string }
>("calendar/regenerateCalendarFeed", async (calendarId, { getState, rejectWithValue }) => {
  try {
    const organizationId = getOrganizationId(getState());
    const response = await calendarApi.regenerateCalendarFeed({
      organizationId,
      calendarId: calendarId ?? "",
    });
    return {
      url: response.url,
      createdAt: response.createdAt ? timestampToIso(response.createdAt) : null,
      lastUsedAt: null,
    };
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to create the link");
  }
});

export const revokeCalendarFeed = createAsyncThunk<
  void,
  string | undefined,
  { state: RootState; rejectValue: string }
>("calendar/revokeCalendarFeed", async (calendarId, { getState, rejectWithValue }) => {
  try {
    const organizationId = getOrganizationId(getState());
    await calendarApi.revokeCalendarFeed({
      organizationId,
      calendarId: calendarId ?? "",
    });
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : "Failed to stop the link");
  }
});
