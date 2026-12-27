import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowSquareOut } from "@phosphor-icons/react";
import { toast } from "sonner";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
import {
  SettingGroupSkeleton,
  SettingGroup,
  SettingsFooter,
  SettingRow,
} from "@/components/ui/settings";
import { Notice } from "@/components/ui/notice";
import { PageHeader, PageContainer } from "@/components/ui/page";
import { Button } from "@/components/ui/button";
import { NumberInput } from "@/components/ui/number-input";
import { Select, type SelectOption } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ToggleSwitch } from "@/components/ui/toggle-switch";
import { friendlyErrorMessage } from "@/config";
import { useDocumentTitle } from "@/shared/hooks/useDocumentTitle";
import { cn } from "@/shared/utils/cn";
import {
  createInternalTimeProject,
  fetchTimePolicy,
  saveTimePolicy,
} from "@/features/projects/store/timeThunks";
import type { TimePeriodType, TimePolicy } from "@/features/projects/types/time";

const ROUNDING_OPTIONS: SelectOption<number>[] = [1, 5, 6, 10, 15].map((minutes) => ({
  value: minutes,
  label: minutes === 1 ? "To the minute" : `${minutes} minutes`,
}));

const PERIOD_OPTIONS: SelectOption<TimePeriodType>[] = [
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" },
];

const WEEK_START_OPTIONS: SelectOption<string>[] = [
  { value: "monday", label: "Monday" },
  { value: "saturday", label: "Saturday" },
  { value: "sunday", label: "Sunday" },
];

const MINUTES_PER_HOUR = 60;
const MAX_HOURS_PER_DAY = 24;
const MAX_LOCK_DELAY_DAYS = 30;
const MAX_MONTH_START_DAY = 28;
const MAX_TIMER_HOURS = 24;
const MAX_HOUR_UTC = 23;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function parseHolidays(text: string): string[] {
  return Array.from(
    new Set(
      text
        .split(/[\n,;\s]+/)
        .map((token) => token.trim())
        .filter((token) => DATE_PATTERN.test(token)),
    ),
  ).sort();
}

export function TimePolicySection() {
  useDocumentTitle("Projects");
  const organizationId = useAppSelector((state) => state.auth.currentOrganizationId);
  return organizationId ? <TimePolicyForm key={organizationId} /> : null;
}

function TimePolicyForm() {
  const dispatch = useAppDispatch();
  const role = useAppSelector((state) => state.auth.currentOrganizationRole);
  const isAdmin = role === "OWNER" || role === "ADMIN";

  const mounted = useRef(false);
  const [form, setForm] = useState<TimePolicy | null>(null);
  const [holidaysText, setHolidaysText] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [creatingInternal, setCreatingInternal] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    mounted.current = true;
    const request = dispatch(fetchTimePolicy());
    void request.then((result) => {
      if (!current) return;
      if (fetchTimePolicy.fulfilled.match(result)) {
        setForm(result.payload);
        setHolidaysText(result.payload.holidays.join("\n"));
      } else if (!result.meta.aborted) {
        setError(friendlyErrorMessage(result.payload ?? "Could not load the time policy"));
      }
      setLoading(false);
    });
    return () => {
      current = false;
      mounted.current = false;
      request.abort();
    };
  }, [dispatch]);

  const save = async () => {
    if (!form || saving) return;
    setSaving(true);
    const result = await dispatch(
      saveTimePolicy({ ...form, holidays: parseHolidays(holidaysText) }),
    );
    if (!mounted.current) return;
    if (saveTimePolicy.fulfilled.match(result)) {
      setForm(result.payload);
      setHolidaysText(result.payload.holidays.join("\n"));
      toast.success("Time policy saved");
    }
    setSaving(false);
  };

  const update = <K extends keyof TimePolicy>(key: K, value: TimePolicy[K]) =>
    setForm((prev) => (prev ? { ...prev, [key]: value } : prev));

  const createInternal = async () => {
    if (creatingInternal) return;
    setCreatingInternal(true);
    try {
      const result = await dispatch(createInternalTimeProject()).unwrap();
      update("internalProjectId", result.projectId);
      toast.success(
        result.created ? `Project ${result.slug} created` : `Project ${result.slug} already exists`,
      );
    } catch {
      // The rejected thunk already raised the toast.
    } finally {
      setCreatingInternal(false);
    }
  };

  const disabled = !isAdmin || saving;
  const approvalsOff = !form?.approvalsEnabled;

  return (
    <PageContainer>
      <PageHeader title="Projects" />

      {error && <Notice tone="danger">{error}</Notice>}

      {loading || !form ? (
        <SettingGroupSkeleton rows={6} />
      ) : (
        <>
          <SettingGroup data-testid="time-policy-tracking">
            <SettingRow
              title="Time tracking"
              description="Time spent stays visible when this is off."
            >
              <ToggleSwitch
                enabled={form.enabled}
                onChange={(v) => update("enabled", v)}
                disabled={disabled}
                data-testid="policy-enabled"
              />
            </SettingRow>
            <SettingRow
              title="Required hours per workday"
              description="Workdays come from each person's scheduling settings."
            >
              <NumberInput
                value={form.requiredMinutesPerDay / MINUTES_PER_HOUR}
                min={0}
                max={MAX_HOURS_PER_DAY}
                step={0.5}
                disabled={disabled}
                onChange={(e) => {
                  const hours = Number(e.target.value);
                  if (Number.isNaN(hours)) return;
                  update(
                    "requiredMinutesPerDay",
                    Math.round(Math.min(MAX_HOURS_PER_DAY, Math.max(0, hours)) * MINUTES_PER_HOUR),
                  );
                }}
                className="w-28"
                data-testid="policy-required-hours"
              />
            </SettingRow>
            <SettingRow
              title="Internal time project"
              description="An organization-wide project with standing tasks for meetings, leave, training, support rotation and admin, pinned first on My time."
            >
              {form.internalProjectId ? (
                <Link
                  to={`/projects/${form.internalProjectId}`}
                  className="flex items-center gap-1 text-sm text-primary hover:underline"
                  data-testid="internal-project-link"
                >
                  Open project
                  <ArrowSquareOut size={14} />
                </Link>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void createInternal()}
                  disabled={disabled || creatingInternal}
                  data-testid="internal-project-create"
                >
                  {creatingInternal ? "Creating..." : "Create project"}
                </Button>
              )}
            </SettingRow>
            <SettingRow title="Timer rounding" description="Rounds half up when a timer stops.">
              <Select
                value={form.timerRoundingMinutes}
                onChange={(v) => update("timerRoundingMinutes", v)}
                options={ROUNDING_OPTIONS}
                disabled={disabled}
                triggerClassName="w-44"
              />
            </SettingRow>
            <SettingRow title="Pause timers after (hours)">
              <NumberInput
                value={form.maxTimerHours}
                min={1}
                max={MAX_TIMER_HOURS}
                disabled={disabled}
                onChange={(e) => {
                  const parsed = Number(e.target.value);
                  if (!Number.isNaN(parsed)) {
                    update(
                      "maxTimerHours",
                      Math.min(MAX_TIMER_HOURS, Math.max(1, Math.round(parsed))),
                    );
                  }
                }}
                className="w-28"
              />
            </SettingRow>
            <SettingRow title="Allow future dates">
              <ToggleSwitch
                enabled={form.allowFutureDates}
                onChange={(v) => update("allowFutureDates", v)}
                disabled={disabled}
              />
            </SettingRow>
            <SettingRow
              title="Limit how far back (days)"
              description="When off, time stays editable until the day is locked."
            >
              <div className="flex items-center gap-3">
                <ToggleSwitch
                  enabled={form.maxDaysBack !== null}
                  onChange={(v) => update("maxDaysBack", v ? 14 : null)}
                  disabled={disabled}
                  data-testid="policy-days-back-toggle"
                />
                {form.maxDaysBack !== null && (
                  <NumberInput
                    value={form.maxDaysBack}
                    min={0}
                    max={365}
                    disabled={disabled}
                    onChange={(e) => {
                      const parsed = Number(e.target.value);
                      if (!Number.isNaN(parsed)) {
                        update("maxDaysBack", Math.min(365, Math.max(0, Math.round(parsed))));
                      }
                    }}
                    className="w-24"
                  />
                )}
              </div>
            </SettingRow>
            <SettingRow
              title="Log time for others"
              description="Reviewers and timekeeping admins may log on someone else's behalf; every such entry is audited."
            >
              <ToggleSwitch
                enabled={form.allowLogForOthers}
                onChange={(v) => update("allowLogForOthers", v)}
                disabled={disabled}
              />
            </SettingRow>
          </SettingGroup>

          <SettingGroup data-testid="time-policy-approvals">
            <SettingRow
              title="Approvals"
              description="People submit each period and their manager or team lead approves it. Submitted and approved periods lock."
            >
              <ToggleSwitch
                enabled={form.approvalsEnabled}
                onChange={(v) => update("approvalsEnabled", v)}
                disabled={disabled}
                data-testid="policy-approvals"
              />
            </SettingRow>
            <div className={cn("divide-y divide-border", approvalsOff && "opacity-50")}>
              <SettingRow title="Period">
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <Select
                    value={form.periodType}
                    onChange={(v) => update("periodType", v)}
                    options={PERIOD_OPTIONS}
                    disabled={disabled || approvalsOff}
                    triggerClassName="w-32"
                  />
                  {form.periodType === "weekly" ? (
                    <Select
                      value={form.weekStart}
                      onChange={(v) => update("weekStart", v)}
                      options={WEEK_START_OPTIONS}
                      disabled={disabled || approvalsOff}
                      triggerClassName="w-32"
                    />
                  ) : (
                    <NumberInput
                      value={form.monthStartDay}
                      min={1}
                      max={MAX_MONTH_START_DAY}
                      disabled={disabled || approvalsOff}
                      onChange={(e) => {
                        const parsed = Number(e.target.value);
                        if (!Number.isNaN(parsed)) {
                          update(
                            "monthStartDay",
                            Math.min(MAX_MONTH_START_DAY, Math.max(1, Math.round(parsed))),
                          );
                        }
                      }}
                      className="w-20"
                      title="Day of the month a period starts on"
                    />
                  )}
                </div>
              </SettingRow>
              <SettingRow
                title="Lock on submit"
                description="A submitted period refuses edits until it is recalled. Off: an edit recalls the period on its own."
              >
                <ToggleSwitch
                  enabled={form.lockOnSubmit}
                  onChange={(v) => update("lockOnSubmit", v)}
                  disabled={disabled || approvalsOff}
                />
              </SettingRow>
              <SettingRow title="Lock delay after a period ends (days)">
                <NumberInput
                  value={form.periodLockDelayDays}
                  min={0}
                  max={MAX_LOCK_DELAY_DAYS}
                  disabled={disabled || approvalsOff}
                  onChange={(e) => {
                    const parsed = Number(e.target.value);
                    if (!Number.isNaN(parsed)) {
                      update(
                        "periodLockDelayDays",
                        Math.min(MAX_LOCK_DELAY_DAYS, Math.max(0, Math.round(parsed))),
                      );
                    }
                  }}
                  className="w-28"
                  data-testid="policy-lock-delay"
                />
              </SettingRow>
              <SettingRow
                title="Auto-submit"
                description="At the lock date, submit every open period that has entries and remind the rest."
              >
                <ToggleSwitch
                  enabled={form.autoSubmit}
                  onChange={(v) => update("autoSubmit", v)}
                  disabled={disabled || approvalsOff}
                />
              </SettingRow>
              <SettingRow
                title="Reminders"
                description="Remind people with an ended period they have not submitted, and reviewers with sheets waiting, once a day at this UTC hour."
              >
                <div className="flex items-center gap-3">
                  <ToggleSwitch
                    enabled={form.remindersEnabled}
                    onChange={(v) => update("remindersEnabled", v)}
                    disabled={disabled || approvalsOff}
                  />
                  <NumberInput
                    value={form.reminderHourUtc}
                    min={0}
                    max={MAX_HOUR_UTC}
                    disabled={disabled || approvalsOff || !form.remindersEnabled}
                    onChange={(e) => {
                      const parsed = Number(e.target.value);
                      if (!Number.isNaN(parsed)) {
                        update(
                          "reminderHourUtc",
                          Math.min(MAX_HOUR_UTC, Math.max(0, Math.round(parsed))),
                        );
                      }
                    }}
                    className="w-20"
                    title="Hour of the day in UTC"
                  />
                </div>
              </SettingRow>
            </div>
            <SettingRow
              title="Holidays"
              description="Days with no required hours. One date per line."
              below={
                <Textarea
                  value={holidaysText}
                  onChange={(e) => setHolidaysText(e.target.value)}
                  disabled={disabled}
                  rows={4}
                  className="font-mono text-xs"
                  placeholder="2026-12-25"
                  data-testid="policy-holidays"
                />
              }
            />
          </SettingGroup>
        </>
      )}

      <SettingsFooter
        onSave={() => void save()}
        saving={saving}
        disabled={!form}
        canEdit={isAdmin}
        testId="policy-save"
      />
    </PageContainer>
  );
}
