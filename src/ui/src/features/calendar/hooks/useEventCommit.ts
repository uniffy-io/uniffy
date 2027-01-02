import { useState, useCallback } from "react";
import { useAppDispatch } from "@/app/hooks";
import { updateEvent } from "@/features/calendar/store/calendarThunks";
import { isRecurringEvent } from "@/features/calendar/utils/recurrence";
import { seriesReach } from "@/features/calendar/utils/seriesEdit";
import type {
  CalendarEvent,
  EventStatus,
  EventTransparency,
  EventVisibility,
  RecurrenceConfig,
  RecurrenceEditScope,
} from "@/features/calendar/types";

/** Field subset of an event update; the routing fields are supplied by the commit hook. */
export interface EventPatch {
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
  categoryId?: string;
  attendeeIds?: string[];
  recurrence?: RecurrenceConfig;
  isFocusTime?: boolean;
  tagIds?: string[];
  reminders?: number[];
  roomId?: string;
  status?: EventStatus;
  visibility?: EventVisibility;
  transparency?: EventTransparency;
  isOutOfOffice?: boolean;
}

/**
 * Fields the backend can apply to a single occurrence (`_collect_update_kwargs` in
 * `domains/calendar/operations.py`). Anything outside this set lands on the master no
 * matter what scope is sent, and is silently dropped for `this_event` /
 * `this_and_following` - so a patch touching one must never be offered a scope.
 */
const OCCURRENCE_SCOPABLE_FIELDS: (keyof EventPatch)[] = [
  "title",
  "description",
  "baseDescription",
  "startTime",
  "endTime",
  "isAllDay",
  "timezone",
  "location",
  "meetingUrl",
  "categoryId",
  "isFocusTime",
  // Cancelling one occurrence materializes an override row that stays
  // visible struck-through; visibility/transparency/OOO stay series-level.
  "status",
];

function isMasterOnly(patch: EventPatch): boolean {
  return (Object.keys(patch) as (keyof EventPatch)[]).some(
    (field) => patch[field] !== undefined && !OCCURRENCE_SCOPABLE_FIELDS.includes(field),
  );
}

/** A picker or a drop can hand back the time the event has already, which is no edit. */
function withoutSameTimes(event: CalendarEvent, patch: EventPatch): EventPatch {
  const edit = { ...patch };
  if (edit.startTime === event.startTime) delete edit.startTime;
  if (edit.endTime === event.endTime) delete edit.endTime;
  return edit;
}

/**
 * Single write path for edits of an event, in its details and on the grid. A recurring series has
 * to know which occurrences an edit covers, so its patch is held until the scope dialog resolves
 * rather than written straight through.
 */
export function useEventCommit() {
  const dispatch = useAppDispatch();
  const [pending, setPending] = useState<{ event: CalendarEvent; patch: EventPatch } | null>(null);

  const commit = useCallback(
    async (event: CalendarEvent, patch: EventPatch): Promise<void> => {
      const edit = withoutSameTimes(event, patch);
      if (Object.keys(edit).length === 0) return;
      // Channel bindings, rooms, tags, reminders, attendees and the recurrence rule itself
      // are series-level; asking which occurrences they apply to would be a question with
      // one real answer, and answering "this event" would drop the change on the floor.
      if (isRecurringEvent(event) && !isMasterOnly(edit)) {
        setPending({ event, patch: edit });
      } else {
        await dispatch(updateEvent({ eventId: event.id, ...edit }));
      }
    },
    [dispatch],
  );

  const resolveScope = useCallback(
    (scope: RecurrenceEditScope) => {
      if (pending) {
        const { event, patch } = pending;
        dispatch(updateEvent({ eventId: event.id, ...patch, ...seriesReach(event, scope) }));
      }
      setPending(null);
    },
    [pending, dispatch],
  );

  const cancelScope = useCallback(() => setPending(null), []);

  return {
    /** Settles once the edit is saved or refused, or waits for an answer about its reach. */
    commit,
    /** For the dialog that asks which events of a series the edit reaches. */
    scopeDialog: { isOpen: pending !== null, onSelect: resolveScope, onClose: cancelScope },
  };
}
