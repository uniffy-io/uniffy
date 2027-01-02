import { useMemo } from "react";
import { CalendarDots, Clock, ArrowsClockwise, Bell } from "@phosphor-icons/react";
import { Select } from "@/components/ui/select";
import { SectionLabel } from "@/features/calendar/components/detail/SectionLabel";
import { cn } from "@/shared/utils/cn";
import { formatDateWithWeekday } from "@/shared/utils/dateFormatting";
import { formatTimeZoneLabel } from "@/shared/utils/timezone";
import { TimeSelect } from "@/features/calendar/components/modals/TimeSelect";
import { EventRepeatField } from "@/features/calendar/components/detail/EventRepeatField";
import { ReminderSelector } from "@/features/calendar/components/modals/ReminderSelector";
import type { CalendarEvent, RecurrenceConfig } from "@/features/calendar/types";
import { DAY_OF_WEEK_LABELS } from "@/features/calendar/constants";
import {
  allDayDayKeys,
  displayParts,
  formatDateWithDay,
  formatTimeRange,
  getTimezoneOffset,
  instantDayKey,
} from "@/features/calendar/utils";
import { addDaysToKey } from "@/features/calendar/utils/dateUtils";
import {
  endingAtClock,
  endingOnDay,
  readingZone,
  startingAtClock,
  startingOnDay,
} from "@/features/calendar/utils/eventTimes";
import type { EventPatch } from "@/features/calendar/hooks/useEventCommit";

/** Hours as a decimal on the clock of a zone (9:15 -> 9.25). */
function getTimeValue(isoString: string, timeZone: string): number {
  const { hours, minutes } = displayParts(isoString, timeZone);
  return hours + minutes / 60;
}

function clockParts(value: number): [hours: number, minutes: number] {
  return [Math.floor(value), Math.round((value % 1) * 60)];
}

/** The days around one, so an event of any year finds its own date in the list. */
function dateOptionsAround(dayKey: string): { value: string; label: string }[] {
  const today = instantDayKey(new Date());
  return Array.from({ length: 91 }, (_, index) => {
    const value = addDaysToKey(dayKey, index - 30);
    const label = formatDateWithWeekday(value);
    return { value, label: value === today ? `Today, ${label}` : label };
  });
}

function describeRecurrence(r: RecurrenceConfig): string {
  const interval = r.interval || 1;
  const plural = interval > 1;

  switch (r.pattern) {
    case "daily": {
      const base = plural ? `Every ${interval} days` : "Daily";
      if (r.daysOfWeek && r.daysOfWeek.length > 0 && r.daysOfWeek.length < 7) {
        if (
          r.daysOfWeek.length === 5 &&
          !r.daysOfWeek.includes("saturday") &&
          !r.daysOfWeek.includes("sunday")
        ) {
          return `${base} (weekdays)`;
        }
        const dayNames = r.daysOfWeek.map((d) => DAY_OF_WEEK_LABELS[d]?.full || d).join(", ");
        return `${base} on ${dayNames}`;
      }
      return base;
    }
    case "weekly":
    case "biweekly": {
      const weeks = r.pattern === "biweekly" ? interval * 2 : interval;
      const prefix = weeks > 1 ? `Every ${weeks} weeks` : "Weekly";
      if (r.daysOfWeek && r.daysOfWeek.length > 0) {
        const dayNames = r.daysOfWeek.map((d) => DAY_OF_WEEK_LABELS[d]?.full || d).join(", ");
        return `${prefix} on ${dayNames}`;
      }
      return prefix;
    }
    case "monthly":
      if (r.dayOfMonth) {
        return plural
          ? `Every ${interval} months on the ${r.dayOfMonth}th`
          : `Monthly on the ${r.dayOfMonth}th`;
      }
      return plural ? `Every ${interval} months` : "Monthly";
    case "yearly":
      return plural ? `Every ${interval} years` : "Yearly";
    default:
      return "Does not repeat";
  }
}

function describeDays(event: CalendarEvent): string {
  if (!event.isAllDay) return formatDateWithDay(event.startTime);
  const { startKey, endKey } = allDayDayKeys(event);
  return startKey === endKey
    ? formatDateWithDay(startKey)
    : `${formatDateWithDay(startKey)} to ${formatDateWithDay(endKey)}`;
}

interface EventScheduleSectionProps {
  event: CalendarEvent;
  canEdit: boolean;
  commit: (patch: EventPatch) => Promise<void>;
}

export function EventScheduleSection({ event, canEdit, commit }: EventScheduleSectionProps) {
  const zone = readingZone(event);
  const startDate = instantDayKey(event.startTime, zone);
  const startTime = getTimeValue(event.startTime, zone);
  const endDate = instantDayKey(event.endTime, zone);
  const endTime = getTimeValue(event.endTime, zone);
  const timezoneLabel = formatTimeZoneLabel(zone);
  const timezoneTitle = `${timezoneLabel} (${getTimezoneOffset(zone)})`;

  const startDateOptions = useMemo(() => dateOptionsAround(startDate), [startDate]);
  const endDateOptions = useMemo(
    () => dateOptionsAround(endDate).filter((option) => option.value >= startDate),
    [endDate, startDate],
  );

  const commitStartDate = (next: string) => commit(startingOnDay(event, next));
  const commitStartTime = (next: number) => commit(startingAtClock(event, ...clockParts(next)));
  const commitEndDate = (next: string) => commit(endingOnDay(event, next));
  const commitEndTime = (next: number) => commit(endingAtClock(event, ...clockParts(next)));

  if (!canEdit) {
    return (
      <div className="space-y-2.5">
        <div className="flex items-center gap-3 text-sm">
          <CalendarDots size={16} weight="duotone" className="text-muted-foreground" />
          <span className="text-foreground">{describeDays(event)}</span>
        </div>
        <div className="flex items-center gap-3 text-sm">
          <Clock size={16} weight="duotone" className="text-muted-foreground" />
          {event.isAllDay ? (
            <span className="text-foreground">All day</span>
          ) : (
            <>
              <span className="text-foreground">
                {formatTimeRange(event.startTime, event.endTime)}
              </span>
              <span className="text-muted-foreground text-xs" title={timezoneTitle}>
                ({timezoneLabel})
              </span>
            </>
          )}
        </div>
        {event.recurrence && event.recurrence.pattern !== "none" && (
          <div className="flex items-center gap-3 text-sm">
            <ArrowsClockwise size={16} weight="duotone" className="text-muted-foreground" />
            <span className="text-foreground">{describeRecurrence(event.recurrence)}</span>
          </div>
        )}
        {event.reminders.length > 0 && (
          <div className="flex items-center gap-3 text-sm">
            <Bell size={16} weight="duotone" className="text-muted-foreground" />
            <span className="text-foreground">
              {event.reminders.map((m) => `${m} min before`).join(", ")}
            </span>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div>
        <SectionLabel
          action={
            <button
              type="button"
              onClick={() => commit({ isAllDay: !event.isAllDay })}
              className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-muted-foreground hover:text-foreground transition-colors"
            >
              <span
                className={cn(
                  "w-3 h-3 rounded-full border-2 transition-colors",
                  event.isAllDay ? "border-primary bg-primary" : "border-muted-foreground",
                )}
              />
              <span>Multi-day</span>
            </button>
          }
        >
          When{" "}
          <span className="normal-case font-normal" title={timezoneTitle}>
            ({timezoneLabel})
          </span>
        </SectionLabel>

        {event.isAllDay ? (
          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-2">
              <Select
                value={startDate}
                onChange={commitStartDate}
                options={startDateOptions}
                size="sm"
                className="w-full"
              />
              <TimeSelect value={startTime} onChange={commitStartTime} className="w-full" compact />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Select
                value={endDate}
                onChange={commitEndDate}
                options={endDateOptions}
                size="sm"
                className="w-full"
              />
              <TimeSelect value={endTime} onChange={commitEndTime} className="w-full" compact />
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            <Select
              value={startDate}
              onChange={commitStartDate}
              options={startDateOptions}
              size="sm"
              className="w-full"
            />
            <div className="grid grid-cols-2 gap-2">
              <TimeSelect value={startTime} onChange={commitStartTime} className="w-full" compact />
              <TimeSelect value={endTime} onChange={commitEndTime} className="w-full" compact />
            </div>
          </div>
        )}
      </div>

      {event.recurrenceId && (
        <p className="text-xs text-muted-foreground italic">
          Modified occurrence of a recurring series
        </p>
      )}

      <EventRepeatField key={event.id} event={event} commit={commit} />

      <div>
        <SectionLabel>Reminders</SectionLabel>
        <ReminderSelector
          value={event.reminders}
          onChange={(reminders) => commit({ reminders })}
          compact
        />
      </div>
    </div>
  );
}
