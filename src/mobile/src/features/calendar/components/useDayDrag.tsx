import React, { useEffect, useRef, useState } from "react";
import { Platform } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import { Gesture } from "react-native-gesture-handler";
import { runOnJS } from "react-native-reanimated";
import { router } from "expo-router";
import * as Haptics from "expo-haptics";
import { RecurrenceEditScope } from "@uniffy/proto/cal/v1/calendar_pb";
import { useAuth } from "@core/providers/AuthContext";
import {
  DAY_MINUTES,
  HOUR_HEIGHT,
  clockLabel,
  eventMinutes,
  minutesToHHMM,
} from "@features/calendar/calendarLayout";
import { OCCURRENCE_SEPARATOR } from "@features/calendar/calendarSerializer";
import type { SerializedEvent } from "@features/calendar/calendarSerializer";
import { RecurrenceScopeSheet } from "@features/calendar/components/RecurrenceScopeSheet";
import { eventDays, firstOccurrenceDate, spanOf, startAt } from "@features/calendar/eventTimes";
import type { EventSpan } from "@features/calendar/eventTimes";
import { ruleInScope, ruleMovedWith, sameRule } from "@features/calendar/recurrenceRule";
import { timePatch } from "@features/calendar/timePatch";
import { eventQueryOptions } from "@features/calendar/useCalendar";
import { useUpdateEvent } from "@features/calendar/useCalendarMutations";
import { alertFailure, tellIfOffline } from "@shared/lib/alertFailure";
import { createValueStore } from "@shared/lib/valueStore";
import type { ValueStore } from "@shared/lib/valueStore";
import {
  instantFromZonedWall,
  zonedDayKey,
  zonedMinutesSinceMidnight,
} from "@shared/lib/zonedTime";
import { roleCanEdit } from "@shared/permissions/contentRoles";

const SNAP_MINUTES = 15;
const FRESH_MINUTES = 60;
const HOLD_MS = 300;

type DayDraft = {
  /** The event on the move, or null for one that is being made. */
  event: SerializedEvent | null;
  startMin: number;
  /** Where the block ends on this day. */
  endMin: number;
  time: string;
};

type DragHandlers = {
  begin: (x: number, y: number) => void;
  move: (distance: number) => void;
  end: (commit: boolean) => void;
};

/** Built once per screen: a new gesture in the middle of a drag would drop the touch. */
function holdAndDrag(handlers: ValueStore<DragHandlers | null>) {
  const begin = (x: number, y: number) => handlers.get()?.begin(x, y);
  const move = (distance: number) => handlers.get()?.move(distance);
  const end = (commit: boolean) => handlers.get()?.end(commit);
  return Gesture.Pan()
    .activateAfterLongPress(HOLD_MS)
    .onStart((event) => {
      runOnJS(begin)(event.x, event.y);
    })
    .onUpdate((event) => {
      runOnJS(move)(event.translationY);
    })
    .onEnd(() => {
      runOnJS(end)(true);
    })
    .onFinalize(() => {
      // After a release the draft is gone already. This clears it when the system took the touch.
      runOnJS(end)(false);
    });
}

function snap(minutes: number): number {
  return Math.round(minutes / SNAP_MINUTES) * SNAP_MINUTES;
}

function buzz(kind: "hold" | "step"): void {
  if (Platform.OS === "web") return;
  void (
    kind === "hold"
      ? Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)
      : Haptics.selectionAsync()
  ).catch(() => {});
}

/** An event of several days starts on its own first day, whichever of them is on screen. */
function movedSpan(event: SerializedEvent, startMin: number): EventSpan {
  const dayKey = zonedDayKey(event.startTime);
  return startAt(spanOf(event), instantFromZonedWall(dayKey, minutesToHHMM(startMin)));
}

function draftOf(event: SerializedEvent, { start, end }: EventSpan): DayDraft {
  return {
    event,
    ...eventMinutes({ startTime: start.toISOString(), endTime: end.toISOString() }),
    time: `${clockLabel(zonedMinutesSinceMidnight(start))} to ${clockLabel(zonedMinutesSinceMidnight(end))}`,
  };
}

function freshDraft(startMin: number): DayDraft {
  const endMin = startMin + FRESH_MINUTES;
  return {
    event: null,
    startMin,
    endMin,
    time: `${clockLabel(startMin)} to ${clockLabel(endMin)}`,
  };
}

/**
 * Hold on a free hour makes an event there, hold on an event moves it. Both snap to a quarter of an
 * hour while the finger drags.
 */
export function useDayDrag(
  dayKey: string,
  eventAt: (x: number, y: number) => SerializedEvent | undefined,
) {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();
  const updateEvent = useUpdateEvent();
  const [draft, setDraft] = useState<DayDraft | null>(null);
  const held = useRef<{ draft: DayDraft; fromMin: number } | null>(null);
  const [pendingMove, setPendingMove] = useState<((scope: RecurrenceEditScope) => void) | null>(
    null,
  );

  const hold = (next: DayDraft, fromMin: number) => {
    held.current = { draft: next, fromMin };
    setDraft(next);
  };

  const begin = (x: number, y: number) => {
    const event = eventAt(x, y);
    if (event) {
      // A hold on an event the reader cannot change does nothing, and makes none below it either.
      if (!roleCanEdit(event.userRole)) return;
      const next = draftOf(event, spanOf(event));
      hold(next, next.startMin);
    } else {
      const touched = Math.floor(((y / HOUR_HEIGHT) * 60) / SNAP_MINUTES) * SNAP_MINUTES;
      const startMin = Math.min(DAY_MINUTES - FRESH_MINUTES, Math.max(0, touched));
      hold(freshDraft(startMin), startMin);
    }
    buzz("hold");
  };

  const move = (distance: number) => {
    if (!held.current) return;
    const { draft: current, fromMin } = held.current;
    const { event } = current;
    const days = event && eventDays(event);
    // What ends on its own day stays in it. A longer event can start at any time of its first day.
    const latest =
      days && days.startKey !== days.endKey
        ? DAY_MINUTES - SNAP_MINUTES
        : DAY_MINUTES - (current.endMin - current.startMin);
    const wanted = fromMin + snap((distance / HOUR_HEIGHT) * 60);
    const startMin = Math.min(latest, Math.max(0, wanted));
    if (startMin === current.startMin) return;
    hold(event ? draftOf(event, movedSpan(event, startMin)) : freshDraft(startMin), fromMin);
    buzz("step");
  };

  const moveEvent = (event: SerializedEvent, startMin: number) => {
    const opened = spanOf(event);
    const next = { ...movedSpan(event, startMin), isAllDay: event.isAllDay };
    if (next.start.getTime() === opened.start.getTime()) return;
    // The first date of a series has the plain id of the series, so its own start names it.
    const [rowId, occurrenceDate = firstOccurrenceDate(event)] =
      event.id.split(OCCURRENCE_SEPARATOR);
    const save = async (scope?: RecurrenceEditScope) => {
      if (tellIfOffline("Could not move")) return;
      const wholeSeries = scope === RecurrenceEditScope.ALL_EVENTS;
      const changesRule = wholeSeries || scope === RecurrenceEditScope.THIS_AND_FOLLOWING;
      // A change that reaches past this date builds on the first day and on the rule of the series,
      // which this grid may not hold.
      const stored = changesRule
        ? await queryClient.fetchQuery({
            ...eventQueryOptions(organizationId, rowId),
            staleTime: 0,
          })
        : event;
      const rule = ruleInScope(stored, scope, occurrenceDate);
      const movedRule = changesRule ? ruleMovedWith(rule, stored, opened.start, next.start) : rule;
      await updateEvent.mutateAsync({
        eventId: rowId,
        ...timePatch({ stored, opened, next, wholeSeries }),
        recurrence: sameRule(rule, movedRule) ? undefined : movedRule,
        recurrenceEditScope: scope,
        occurrenceDate: scope === undefined ? undefined : occurrenceDate,
      });
    };
    const apply = (scope?: RecurrenceEditScope) => {
      save(scope).catch(alertFailure("Could not move", "The event was not moved."));
    };
    if (event.isRecurring) setPendingMove(() => apply);
    else apply();
  };

  const end = (commit: boolean) => {
    const done = held.current?.draft;
    held.current = null;
    setDraft(null);
    if (!commit || !done) return;
    if (done.event) {
      moveEvent(done.event, done.startMin);
      return;
    }
    router.push({
      pathname: "/calendar/create",
      params: {
        date: dayKey,
        start: minutesToHHMM(done.startMin),
        end: minutesToHHMM(done.endMin),
      },
    });
  };

  const [handlers] = useState(() => createValueStore<DragHandlers | null>(null));
  useEffect(() => {
    handlers.set({ begin, move, end });
  });
  const [gesture] = useState(() => holdAndDrag(handlers));

  return {
    gesture,
    draft,
    sheet: (
      <RecurrenceScopeSheet
        visible={pendingMove !== null}
        action="edit"
        busy={updateEvent.isPending}
        onClose={() => setPendingMove(null)}
        onSelect={(scope) => {
          pendingMove?.(scope);
          setPendingMove(null);
        }}
      />
    ),
  };
}
