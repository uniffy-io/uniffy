import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
import { useDocumentTitle } from "@/shared/hooks/useDocumentTitle";
import { Notice } from "@/components/ui/notice";
import {
  SettingGroup,
  SettingsFooter,
  SettingRow,
  SettingGroupSkeleton,
} from "@/components/ui/settings";
import { PageHeader, PageContainer } from "@/components/ui/page";
import { Button } from "@/components/ui/button";
import { Select, type SelectOption } from "@/components/ui/select";
import { ToggleSwitch } from "@/components/ui/toggle-switch";
import { fetchCalendarPolicy, updateCalendarPolicy } from "@/features/calendar/store";
import type { CalendarPolicyAudience, ProviderSyncAudience } from "@/features/calendar/types";
import { CalendarProviderApps } from "@/features/admin/components/calendar/CalendarProviderApps";

const AUDIENCE_OPTIONS: SelectOption<CalendarPolicyAudience>[] = [
  { value: "everyone", label: "Every member" },
  { value: "admins", label: "Org and calendar admins" },
];

const PROVIDER_AUDIENCE_OPTIONS: SelectOption<ProviderSyncAudience>[] = [
  { value: "off", label: "Off" },
  { value: "admins", label: "Org admins only" },
  { value: "everyone", label: "Every member" },
];

interface PolicyForm {
  teamCalendarCreators: CalendarPolicyAudience;
  orgWideCalendarSharers: CalendarPolicyAudience;
  allowExternalSubscriptions: boolean;
  providerSyncAudience: ProviderSyncAudience;
  allowProviderWrites: boolean;
}

export function CalendarPolicySection() {
  useDocumentTitle("Calendar");
  const dispatch = useAppDispatch();
  const organizationId = useAppSelector((state) => state.auth.currentOrganizationId);
  const role = useAppSelector((state) => state.auth.currentOrganizationRole);
  const policy = useAppSelector((state) => state.calendar.calendarPolicy);
  const isAdmin = role === "OWNER" || role === "ADMIN";

  // Edits live here until saved; the stored policy seeds them.
  const [draft, setDraft] = useState<PolicyForm | null>(null);
  const [saving, setSaving] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const form: PolicyForm | null =
    draft ??
    (policy
      ? {
          teamCalendarCreators: policy.teamCalendarCreators,
          orgWideCalendarSharers: policy.orgWideCalendarSharers,
          allowExternalSubscriptions: policy.allowExternalSubscriptions,
          providerSyncAudience: policy.providerSyncAudience,
          allowProviderWrites: policy.allowProviderWrites,
        }
      : null);

  const load = useCallback(
    () =>
      dispatch(fetchCalendarPolicy()).then((outcome) =>
        setLoadFailed(fetchCalendarPolicy.rejected.match(outcome)),
      ),
    [dispatch],
  );

  useEffect(() => {
    if (organizationId) void load();
  }, [load, organizationId]);

  const save = async () => {
    if (!form || saving) return;
    setSaving(true);
    const outcome = await dispatch(updateCalendarPolicy(form));
    setSaving(false);
    if (updateCalendarPolicy.fulfilled.match(outcome)) {
      setDraft(null);
      toast.success("Calendar policy saved");
    }
  };

  const disabled = !isAdmin || saving;

  return (
    <PageContainer>
      <PageHeader title="Calendar" />

      {!form ? (
        loadFailed ? (
          <Notice
            tone="danger"
            action={
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setLoadFailed(false);
                  void load();
                }}
              >
                Retry
              </Button>
            }
          >
            The calendar policy could not be loaded.
          </Notice>
        ) : (
          <SettingGroupSkeleton rows={5} />
        )
      ) : (
        <SettingGroup>
          <SettingRow stackOnMobile title="Who can create additional calendars">
            <AudienceSelect
              title="Who can create additional calendars"
              value={form.teamCalendarCreators}
              onChange={(value) => setDraft({ ...form, teamCalendarCreators: value })}
              disabled={disabled}
            />
          </SettingRow>
          <SettingRow stackOnMobile title="Who can share a calendar with the whole organization">
            <AudienceSelect
              title="Who can share a calendar with the whole organization"
              value={form.orgWideCalendarSharers}
              onChange={(value) => setDraft({ ...form, orgWideCalendarSharers: value })}
              disabled={disabled}
            />
          </SettingRow>
          <SettingRow
            title="Members can subscribe to external calendars"
            description="Your servers fetch each link on a schedule. Turning this off pauses existing subscriptions."
          >
            <ToggleSwitch
              enabled={form.allowExternalSubscriptions}
              onChange={(value) => setDraft({ ...form, allowExternalSubscriptions: value })}
              disabled={disabled}
              ariaLabel="Members can subscribe to external calendars"
            />
          </SettingRow>
          <SettingRow
            stackOnMobile
            title="Who can connect Google and Microsoft calendars"
            description="Turning this off pauses every connected account."
          >
            <Select
              value={form.providerSyncAudience}
              onChange={(value) => setDraft({ ...form, providerSyncAudience: value })}
              options={PROVIDER_AUDIENCE_OPTIONS}
              disabled={disabled}
              triggerClassName="w-full sm:w-64"
              ariaLabel="Who can connect Google and Microsoft calendars"
            />
          </SettingRow>
          <SettingRow
            title="Allow edits to sync back to Google and Microsoft"
            description="When off, every connected calendar is read-only in Uniffy."
          >
            <ToggleSwitch
              enabled={form.allowProviderWrites}
              onChange={(value) => setDraft({ ...form, allowProviderWrites: value })}
              disabled={disabled || form.providerSyncAudience === "off"}
              ariaLabel="Allow edits to sync back to Google and Microsoft"
            />
          </SettingRow>
        </SettingGroup>
      )}

      <SettingsFooter
        onSave={() => void save()}
        saving={saving}
        disabled={!draft}
        canEdit={isAdmin}
      />

      {isAdmin && organizationId && <CalendarProviderApps />}
    </PageContainer>
  );
}

interface AudienceSelectProps {
  title: string;
  value: CalendarPolicyAudience;
  onChange: (value: CalendarPolicyAudience) => void;
  disabled: boolean;
}

function AudienceSelect({ title, value, onChange, disabled }: AudienceSelectProps) {
  return (
    <Select
      value={value}
      onChange={onChange}
      options={AUDIENCE_OPTIONS}
      disabled={disabled}
      triggerClassName="w-full sm:w-64"
      ariaLabel={title}
    />
  );
}
