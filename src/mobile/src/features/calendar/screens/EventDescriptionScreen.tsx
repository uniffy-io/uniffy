import React, { useMemo, useState } from "react";
import { Keyboard } from "react-native";
import { useLocalSearchParams } from "expo-router";
import type { RecurrenceEditScope } from "@uniffy/proto/cal/v1/calendar_pb";
import { RecurrenceScopeSheet } from "@features/calendar/components/RecurrenceScopeSheet";
import { eventRow } from "@features/calendar/eventRow";
import { firstOccurrenceDate } from "@features/calendar/eventTimes";
import { dayIdAfterSave } from "@features/calendar/recurrenceRule";
import { useEvent } from "@features/calendar/useCalendar";
import { useUpdateEvent } from "@features/calendar/useCalendarMutations";
import { NotOpened } from "@shared/components/ErrorState";
import { DescriptionEditor } from "@shared/editor/DescriptionEditor";
import { alertFailure, tellIfOffline } from "@shared/lib/alertFailure";
import { readState } from "@shared/lib/failedRead";
import { renamePageBelow } from "@shared/navigation/openRoute";
import { roleCanEdit } from "@shared/permissions/contentRoles";

export function EventDescriptionScreen() {
  const { eventId } = useLocalSearchParams<{ eventId: string }>();
  const eventQuery = useEvent(eventId);
  const event = eventQuery.data;
  const { rowId, isSeries, occurrenceDate } = eventRow(eventId, event);
  const updateEvent = useUpdateEvent();
  // Written and waiting for the answer how far it reaches.
  const [written, setWritten] = useState<{ description: string; baseDescription: string }>();
  const [asking, setAsking] = useState(false);

  const save = (scope: RecurrenceEditScope) => {
    setAsking(false);
    if (!event || !written || tellIfOffline("Could not save")) return;
    const dayKey = occurrenceDate ?? firstOccurrenceDate(event);
    updateEvent.mutate(
      { eventId: rowId, ...written, recurrenceEditScope: scope, occurrenceDate: dayKey },
      {
        onSuccess: (saved) => {
          const dayId = dayIdAfterSave({
            eventId: rowId,
            savedId: saved.event?.id ?? rowId,
            scope,
            dayKey,
            ruleChosen: false,
          });
          // The page below shows a day that has another name after the save.
          if (dayId) renamePageBelow("calendar/[id]", dayId);
        },
        onError: alertFailure("Could not save", "The description was not saved."),
      },
    );
  };

  return (
    <>
      <DescriptionEditor
        contentType="CALENDAR_EVENT"
        item={useMemo(
          () =>
            event && {
              id: rowId,
              description: event.description,
              canEdit: roleCanEdit(event.userRole) && !event.detailsHidden,
              isLive: !isSeries,
            },
          [event, rowId, isSeries],
        )}
        readAt={eventQuery.dataUpdatedAt}
        state={readState(eventQuery)}
        error={
          <NotOpened
            what="event"
            error={eventQuery.error}
            retrying={eventQuery.isFetching}
            onRetry={() => void eventQuery.refetch()}
          />
        }
        place="calendar"
        placeholder="Agenda, links, notes"
        onSave={(description, baseDescription) => {
          Keyboard.dismiss();
          setWritten({ description, baseDescription });
          setAsking(true);
        }}
        saving={updateEvent.isPending}
        saved={updateEvent.isSuccess}
      />
      <RecurrenceScopeSheet
        visible={asking}
        action="edit"
        onClose={() => setAsking(false)}
        onSelect={save}
      />
    </>
  );
}
