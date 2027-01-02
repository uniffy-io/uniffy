import { useState } from "react";
import { ArrowsClockwise } from "@phosphor-icons/react";
import { cn } from "@/shared/utils/cn";
import { Select } from "@/components/ui/select";
import { DatePicker } from "@/components/ui/date-picker";
import { NumberInput } from "@/components/ui/number-input";
import type { RecurrenceConfig, RecurrencePattern, DayOfWeek } from "@/features/calendar/types";
import { RECURRENCE_LABELS, DAY_OF_WEEK_LABELS } from "@/features/calendar/constants";
import { instantDayKey } from "@/features/calendar/utils/dateUtils";
import {
  DEFAULT_TIMES,
  MAX_TIMES,
  dayOfMonth,
  endDateOn,
  isWeekly,
  ruleWithEnd,
  ruleWithPattern,
} from "@/features/calendar/utils/recurrence";
import type { RecurrenceEnd, SeriesDays } from "@/features/calendar/utils/recurrence";

const PATTERN_OPTIONS = (Object.keys(RECURRENCE_LABELS) as RecurrencePattern[]).map((pattern) => ({
  value: pattern,
  label: RECURRENCE_LABELS[pattern],
}));

const DAY_KEYS = Object.keys(DAY_OF_WEEK_LABELS) as DayOfWeek[];

function getIntervalUnit(pattern: RecurrencePattern): string {
  switch (pattern) {
    case "daily":
      return "day(s)";
    case "weekly":
      return "week(s)";
    case "monthly":
      return "month(s)";
    case "yearly":
      return "year(s)";
    default:
      return "";
  }
}

function getEndCondition(config: RecurrenceConfig): RecurrenceEnd {
  if (config.maxOccurrences) return "after";
  if (config.endDate) return "on_date";
  return "never";
}

const INPUT_CLASS = "h-auto w-16 px-2 py-1 text-xs text-foreground text-center transition-all";

interface RuleNumberProps {
  value: number;
  max: number;
  onCommit: (next: number) => void;
  disabled?: boolean;
}

/** Commits on blur or Enter, since a number typed halfway is another rule. */
function RuleNumber({ value, max, onCommit, disabled }: RuleNumberProps) {
  const [draft, setDraft] = useState<string | null>(null);

  const handleCommit = () => {
    setDraft(null);
    if (!draft) return;
    const next = Math.max(1, Math.min(max, Math.round(Number(draft))));
    if (next !== value) onCommit(next);
  };

  return (
    <NumberInput
      min={1}
      max={max}
      value={draft ?? value}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={handleCommit}
      onKeyDown={(e) => {
        if (e.key === "Enter") handleCommit();
      }}
      disabled={disabled}
      className={INPUT_CLASS}
    />
  );
}

interface RecurrenceSelectorProps {
  value: RecurrenceConfig | undefined;
  onChange: (config: RecurrenceConfig | undefined) => void;
  days: SeriesDays;
}

export function RecurrenceSelector({ value, onChange, days }: RecurrenceSelectorProps) {
  const { openKey, zone } = days;
  const pattern = value?.pattern ?? "none";

  const [endCondition, setEndCondition] = useState<RecurrenceEnd>(() =>
    value ? getEndCondition(value) : "never",
  );

  const handlePatternChange = (newPattern: RecurrencePattern) => {
    if (newPattern === "none") {
      onChange(undefined);
      setEndCondition("never");
      return;
    }

    onChange({
      ...ruleWithPattern(value, newPattern, openKey),
      endDate: endCondition === "on_date" ? value?.endDate : undefined,
      maxOccurrences: endCondition === "after" ? value?.maxOccurrences : undefined,
    });
  };

  const handleIntervalChange = (interval: number) => {
    if (value) onChange({ ...value, interval });
  };

  const handleDayToggle = (day: DayOfWeek) => {
    if (!value) return;
    const current = value.daysOfWeek ?? [];
    const updated = current.includes(day) ? current.filter((d) => d !== day) : [...current, day];
    onChange({ ...value, daysOfWeek: updated });
  };

  const handleDayOfMonthChange = (day: number) => {
    if (value) onChange({ ...value, dayOfMonth: day });
  };

  const handleEndConditionChange = (condition: RecurrenceEnd) => {
    setEndCondition(condition);
    if (!value) return;
    const next = ruleWithEnd(value, condition, days);
    // A series without an end stays as it is until someone picks the date.
    if (condition === "on_date" && !next.endDate) return;
    onChange(next);
  };

  const handleMaxOccurrencesChange = (maxOccurrences: number) => {
    if (value) onChange({ ...value, maxOccurrences });
  };

  const handleEndDateChange = (dayKey: string) => {
    if (value) onChange({ ...value, endDate: dayKey ? endDateOn(dayKey, zone) : undefined });
  };

  const showDetails = pattern !== "none";
  const intervalUnit = getIntervalUnit(pattern);
  const showDayToggles = pattern === "daily" || isWeekly(pattern);
  const showDayOfMonth = pattern === "monthly";

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-sm font-medium text-foreground">
        <ArrowsClockwise size={16} weight="duotone" className="text-muted-foreground" />
        <span>Repeat</span>
      </div>

      <Select
        value={pattern}
        onChange={(val) => handlePatternChange(val as RecurrencePattern)}
        options={PATTERN_OPTIONS}
        className="w-full"
        size="sm"
      />

      {showDetails && (
        <div className="space-y-3 pl-1">
          {intervalUnit && (
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">Every</span>
              <RuleNumber max={99} value={value?.interval ?? 1} onCommit={handleIntervalChange} />
              <span className="text-xs text-muted-foreground">{intervalUnit}</span>
            </div>
          )}

          {showDayToggles && (
            <div className="space-y-1.5">
              <label className="block text-xs text-muted-foreground">
                {pattern === "daily" ? "Repeat on" : "On days"}
              </label>
              <div className="flex gap-1">
                {DAY_KEYS.map((day) => {
                  const isSelected = value?.daysOfWeek?.includes(day) ?? false;
                  return (
                    <button
                      key={day}
                      type="button"
                      onClick={() => handleDayToggle(day)}
                      className={cn(
                        "w-8 h-8 text-xs rounded-md border transition-all font-medium",
                        isSelected
                          ? "border-primary bg-primary/10 text-foreground"
                          : "border-border bg-muted/30 text-muted-foreground hover:bg-muted hover:text-foreground",
                      )}
                      title={DAY_OF_WEEK_LABELS[day].full}
                    >
                      {DAY_OF_WEEK_LABELS[day].short}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {showDayOfMonth && (
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">On day</span>
              <RuleNumber
                max={31}
                value={value?.dayOfMonth ?? dayOfMonth(openKey)}
                onCommit={handleDayOfMonthChange}
              />
              <span className="text-xs text-muted-foreground">of the month</span>
            </div>
          )}

          <div className="space-y-1.5">
            <label className="block text-xs text-muted-foreground">Ends</label>
            <div className="space-y-2">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="radio"
                  name="recurrence-end"
                  checked={endCondition === "never"}
                  onChange={() => handleEndConditionChange("never")}
                  className="accent-primary"
                />
                <span className="text-xs text-foreground">Never</span>
              </label>

              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="radio"
                  name="recurrence-end"
                  checked={endCondition === "after"}
                  onChange={() => handleEndConditionChange("after")}
                  className="accent-primary"
                />
                <span className="text-xs text-foreground">After</span>
                <RuleNumber
                  max={MAX_TIMES}
                  value={value?.maxOccurrences ?? DEFAULT_TIMES}
                  onCommit={handleMaxOccurrencesChange}
                  disabled={endCondition !== "after"}
                />
                <span className="text-xs text-foreground">occurrences</span>
              </label>

              <div className="flex items-center gap-2">
                <label className="flex items-center gap-2 cursor-pointer shrink-0">
                  <input
                    type="radio"
                    name="recurrence-end"
                    checked={endCondition === "on_date"}
                    onChange={() => handleEndConditionChange("on_date")}
                    className="accent-primary"
                  />
                  <span className="text-xs text-foreground">On</span>
                </label>
                <DatePicker
                  value={value?.endDate ? instantDayKey(value.endDate, zone) : ""}
                  onChange={handleEndDateChange}
                  disabled={endCondition !== "on_date"}
                  placeholder="Pick end date"
                  className={cn(
                    "max-w-[200px]",
                    endCondition !== "on_date" && "opacity-50 pointer-events-none",
                  )}
                />
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
