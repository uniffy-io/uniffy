import { EventActivityAction } from "@uniffy/proto/cal/v1/calendar_pb";
import { formatCalendarDate, type SerializedActivity } from "@features/calendar/calendarSerializer";

const ACTION_LABELS: Record<number, string> = {
  [EventActivityAction.CREATED]: "created the event",
  [EventActivityAction.TITLE_CHANGED]: "renamed the event",
  [EventActivityAction.SCHEDULE_CHANGED]: "changed the schedule",
  [EventActivityAction.LOCATION_CHANGED]: "changed the location",
  [EventActivityAction.MEETING_CHANGED]: "changed the meeting",
  [EventActivityAction.DESCRIPTION_CHANGED]: "edited the description",
  [EventActivityAction.CATEGORY_CHANGED]: "changed the category",
  [EventActivityAction.CALENDAR_CHANGED]: "moved the event to another calendar",
  [EventActivityAction.RECURRENCE_CHANGED]: "changed the recurrence",
  [EventActivityAction.REMINDERS_CHANGED]: "changed the reminders",
  [EventActivityAction.ATTENDEES_ADDED]: "added attendees",
  [EventActivityAction.ATTENDEES_REMOVED]: "removed attendees",
  [EventActivityAction.RESPONSE_CHANGED]: "responded to the invitation",
  [EventActivityAction.FIELD_UPDATED]: "updated a field",
};

/** What somebody did to an event, starting with the verb. */
export function activityText({
  action,
  fieldId,
  previousValue,
}: Pick<SerializedActivity, "action" | "fieldId" | "previousValue">): string {
  if (fieldId === "removed_days" && previousValue) {
    const days = previousValue.split(", ");
    const names = days.map(formatCalendarDate).join("; ");
    return `removed the edited ${days.length === 1 ? "event" : "events"} on ${names}, which the new rule leaves out`;
  }
  return ACTION_LABELS[action] ?? "updated the event";
}
