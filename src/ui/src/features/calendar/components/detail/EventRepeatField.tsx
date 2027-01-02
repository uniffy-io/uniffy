import { useEffect, useRef, useState } from "react";
import { useAppDispatch } from "@/app/hooks";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { RecurrenceSelector } from "@/features/calendar/components/modals/RecurrenceSelector";
import type { EventPatch } from "@/features/calendar/hooks/useEventCommit";
import { fetchFirstDay, previewRecurrence } from "@/features/calendar/store/calendarThunks";
import type { CalendarEvent, RecurrenceConfig } from "@/features/calendar/types";
import { instantDayKey } from "@/features/calendar/utils";
import { eventZone } from "@/features/calendar/utils/dateUtils";
import { masterEventId } from "@/features/calendar/utils/occurrenceIds";
import { isRecurringEvent } from "@/features/calendar/utils/recurrence";
import { questionBefore } from "@/features/calendar/utils/ruleQuestion";

const NO_RECURRENCE: RecurrenceConfig = { pattern: "none", interval: 1 };

/** Undefined until the server has answered for a later day of a series. */
function useFirstDay(event: CalendarEvent, openKey: string): string | undefined {
  const dispatch = useAppDispatch();
  const [firstKey, setFirstKey] = useState<string>();
  const isLaterDay = masterEventId(event.id) !== event.id;

  useEffect(() => {
    if (!isLaterDay) return;
    const request = dispatch(fetchFirstDay(event.id));
    request.unwrap().then(setFirstKey, () => undefined);
    return () => request.abort();
  }, [dispatch, event.id, event.updatedAt, isLaterDay]);

  return isLaterDay ? firstKey : openKey;
}

interface EventRepeatFieldProps {
  event: CalendarEvent;
  commit: (patch: EventPatch) => Promise<void>;
}

/** The rule of a saved event. It applies to the whole series, so losing days takes a yes. */
export function EventRepeatField({ event, commit }: EventRepeatFieldProps) {
  const dispatch = useAppDispatch();
  const zone = eventZone(event);
  const openKey = instantDayKey(event.startTime, zone);
  const firstKey = useFirstDay(event, openKey);
  const days = { firstKey: firstKey ?? openKey, openKey, zone };
  const [question, setQuestion] = useState<ReturnType<typeof questionBefore>>();
  const [dropped, setDropped] = useState(0);
  // What someone picked until the event has it, so the next pick builds on it.
  const [picked, setPicked] = useState<RecurrenceConfig>();
  const latest = useRef<RecurrenceConfig>(undefined);

  const drop = () => {
    setQuestion(undefined);
    setPicked(undefined);
    setDropped((count) => count + 1);
  };

  const save = async (rule: RecurrenceConfig) => {
    await commit({ recurrence: rule });
    if (latest.current === rule) setPicked(undefined);
  };

  // An unset field is one nobody touched, so a rule that is gone has to be named.
  const handleChange = async (rule: RecurrenceConfig = NO_RECURRENCE) => {
    latest.current = rule;
    setPicked(rule);
    if (isRecurringEvent(event)) {
      const answer = await dispatch(previewRecurrence({ eventId: event.id, recurrence: rule }));
      if (latest.current !== rule) return;
      if (!previewRecurrence.fulfilled.match(answer)) return drop();
      const asks = questionBefore(event, rule, days, answer.payload);
      if (asks) return setQuestion(asks);
    }
    await save(rule);
  };

  const handleConfirm = () => {
    setQuestion(undefined);
    if (picked) void save(picked);
  };

  return (
    <>
      <fieldset disabled={!firstKey} className="min-w-0">
        <RecurrenceSelector
          // Starts over after a change that was dropped, so it shows the stored rule again.
          key={dropped}
          value={picked ?? event.recurrence}
          onChange={handleChange}
          days={days}
        />
      </fieldset>

      <ConfirmDialog
        isOpen={question !== undefined}
        onClose={drop}
        onConfirm={handleConfirm}
        title={question?.title}
        message={question?.message}
        confirmLabel={question?.confirmLabel}
      />
    </>
  );
}
