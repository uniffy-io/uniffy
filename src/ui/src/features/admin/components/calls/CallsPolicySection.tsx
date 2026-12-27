import {
  SettingGroupSkeleton,
  SettingGroup,
  SettingsFooter,
  SettingRow,
} from "@/components/ui/settings";
import { Notice } from "@/components/ui/notice";
import { PageHeader, PageContainer } from "@/components/ui/page";
import { MultiSelect } from "@/components/ui/multi-select";
import { selectChannels } from "@/features/chat/store/chatChannelsSlice";
import { fetchChannels, fetchPublicChannels } from "@/features/chat/store/chatThunks";
import type { ChatChannel } from "@/features/chat/types";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ToggleSwitch } from "@/components/ui/toggle-switch";
import { toast } from "sonner";
import { useAppSelector, useAppDispatch } from "@/app/hooks";
import { useDocumentTitle } from "@/shared/hooks/useDocumentTitle";
import { friendlyErrorMessage } from "@/config";
import { callsApi } from "@/features/calls/api/callsApi";
import { NumberInput } from "@/components/ui/number-input";
import { Select, type SelectOption } from "@/components/ui/select";
import { ScreenShareQuality } from "@uniffy/proto/calls/v1/calls_pb";

interface PolicyForm {
  townHallEnabled: boolean;
  townHallChannelIds: string[];
  callsEnabled: boolean;
  maxParticipants: number;
  maxDurationMinutes: number;
  maxScreenShareQualityDirect: ScreenShareQuality;
  maxScreenShareQualityGroup: ScreenShareQuality;
  maxScreenShareQualityChannel: ScreenShareQuality;
}

const QUALITY_OPTIONS: SelectOption<ScreenShareQuality>[] = [
  { value: ScreenShareQuality.UNSPECIFIED, label: "Use default" },
  { value: ScreenShareQuality.BALANCED, label: "Balanced" },
  { value: ScreenShareQuality.HIGH, label: "High" },
  { value: ScreenShareQuality.MAX, label: "Maximum" },
];

const QUALITY_CALL_TYPES: {
  key:
    | "maxScreenShareQualityDirect"
    | "maxScreenShareQualityGroup"
    | "maxScreenShareQualityChannel";
  label: string;
}[] = [
  { key: "maxScreenShareQualityDirect", label: "Direct (1:1)" },
  { key: "maxScreenShareQualityGroup", label: "Group DM" },
  { key: "maxScreenShareQualityChannel", label: "Channel" },
];

export function CallsPolicySection() {
  useDocumentTitle("Calls");
  const dispatch = useAppDispatch();
  const joinedChannels = useAppSelector(selectChannels);
  const [publicChannels, setPublicChannels] = useState<ChatChannel[]>([]);
  useEffect(() => {
    void dispatch(fetchChannels());
    void dispatch(fetchPublicChannels())
      .unwrap()
      .then(setPublicChannels)
      .catch(() => {});
  }, [dispatch]);
  const organizationId = useAppSelector((state) => state.auth.currentOrganizationId);
  const role = useAppSelector((state) => state.auth.currentOrganizationRole);
  const isAdmin = role === "OWNER" || role === "ADMIN";

  const [form, setForm] = useState<PolicyForm | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A restriction can name channels this admin has not joined or that were archived;
  // they stay listed so the policy never reads as "All channels" while it is narrower.
  const townHallOptions = useMemo(() => {
    const byId = new Map<string, string>();
    for (const channel of [...publicChannels, ...joinedChannels]) {
      if (
        !channel.isArchived &&
        (channel.channelType === "PUBLIC" || channel.channelType === "PRIVATE")
      )
        byId.set(channel.id, channel.name);
    }
    for (const id of form?.townHallChannelIds ?? []) {
      if (!byId.has(id)) byId.set(id, "Channel you cannot see");
    }
    return [...byId].map(([value, label]) => ({ value, label }));
  }, [publicChannels, joinedChannels, form?.townHallChannelIds]);

  const reload = useCallback(async () => {
    if (!organizationId) return;
    setLoading(true);
    setError(null);
    try {
      const response = await callsApi.getOrgCallPolicy({ organizationId });
      const policy = response.policy;
      setForm(
        policy
          ? {
              callsEnabled: policy.callsEnabled,
              townHallEnabled: policy.townHallEnabled,
              townHallChannelIds: [...policy.townHallChannelIds],
              maxParticipants: policy.maxParticipants,
              maxDurationMinutes: policy.maxDurationMinutes,
              maxScreenShareQualityDirect: policy.maxScreenShareQualityDirect,
              maxScreenShareQualityGroup: policy.maxScreenShareQualityGroup,
              maxScreenShareQualityChannel: policy.maxScreenShareQualityChannel,
            }
          : null,
      );
    } catch (err) {
      setError(
        friendlyErrorMessage(err instanceof Error ? err.message : String(err)) ??
          "Could not load call policy",
      );
    } finally {
      setLoading(false);
    }
  }, [organizationId]);

  useEffect(() => {
    // eslint-disable-next-line react/react-compiler -- fetch on mount; reload raises the loading flag before awaiting the API
    void reload();
  }, [reload]);

  const save = async () => {
    if (!organizationId || !form || saving) return;
    setSaving(true);
    try {
      const response = await callsApi.updateOrgCallPolicy({ organizationId, ...form });
      const policy = response.policy;
      if (policy) {
        setForm({
          callsEnabled: policy.callsEnabled,
          townHallEnabled: policy.townHallEnabled,
          townHallChannelIds: [...policy.townHallChannelIds],
          maxParticipants: policy.maxParticipants,
          maxDurationMinutes: policy.maxDurationMinutes,
          maxScreenShareQualityDirect: policy.maxScreenShareQualityDirect,
          maxScreenShareQualityGroup: policy.maxScreenShareQualityGroup,
          maxScreenShareQualityChannel: policy.maxScreenShareQualityChannel,
        });
      }
      toast.success("Call policy saved");
    } catch (err) {
      toast.error(
        friendlyErrorMessage(err instanceof Error ? err.message : String(err)) ??
          "Could not save call policy",
      );
    } finally {
      setSaving(false);
    }
  };

  const update = <K extends keyof PolicyForm>(key: K, value: PolicyForm[K]) =>
    setForm((prev) => (prev ? { ...prev, [key]: value } : prev));

  const disabled = !isAdmin || saving;

  return (
    <PageContainer>
      <PageHeader title="Calls" />

      {error && <Notice tone="danger">{error}</Notice>}

      {loading || !form ? (
        <SettingGroupSkeleton rows={5} />
      ) : (
        <SettingGroup>
          <SettingRow title="Calls enabled">
            <ToggleSwitch
              ariaLabel="Calls enabled"
              enabled={form.callsEnabled}
              onChange={(v) => update("callsEnabled", v)}
              disabled={disabled}
            />
          </SettingRow>

          <SettingRow
            title="Town halls"
            description="Let hosts run calls with speakers and a listening audience. Applies when starting or switching call mode."
            below={
              form.townHallEnabled && (
                <div className="max-w-md space-y-1.5">
                  <p className="text-sm text-muted-foreground">Town hall channels</p>
                  <MultiSelect
                    value={form.townHallChannelIds}
                    onChange={(value) => update("townHallChannelIds", value)}
                    options={townHallOptions}
                    disabled={disabled}
                    searchable
                    ariaLabel="Town hall channels"
                    placeholder="All channels"
                  />
                </div>
              )
            }
          >
            <ToggleSwitch
              ariaLabel="Town halls enabled"
              enabled={form.townHallEnabled}
              onChange={(value) => update("townHallEnabled", value)}
              disabled={disabled}
            />
          </SettingRow>
          <SettingRow
            title="Screen share quality"
            description="Applies when joining a call. Default means maximum for direct calls and the server default for group and channel calls. Custom clients may exceed this setting."
            below={
              <div className="flex flex-col gap-3">
                {QUALITY_CALL_TYPES.map(({ key, label }) => (
                  <div
                    key={key}
                    className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <span className="text-sm text-foreground">{label}</span>
                    <Select
                      value={form[key]}
                      onChange={(v) => update(key, v)}
                      options={QUALITY_OPTIONS}
                      disabled={disabled}
                      triggerClassName="w-full sm:w-64"
                    />
                  </div>
                ))}
              </div>
            }
          />

          <SettingRow
            title="Maximum participants"
            description="Counts connected devices, not people. Applies to new calls."
          >
            <ClampedNumberInput
              value={form.maxParticipants}
              min={1}
              max={1000}
              onChange={(v) => update("maxParticipants", v)}
              disabled={disabled}
            />
          </SettingRow>

          <SettingRow title="Maximum duration (minutes)">
            <ClampedNumberInput
              value={form.maxDurationMinutes}
              min={1}
              max={1440}
              onChange={(v) => update("maxDurationMinutes", v)}
              disabled={disabled}
            />
          </SettingRow>
        </SettingGroup>
      )}

      <SettingsFooter
        onSave={() => void save()}
        saving={saving}
        disabled={!form}
        canEdit={isAdmin}
      />
    </PageContainer>
  );
}

function ClampedNumberInput({
  value,
  min,
  max,
  onChange,
  disabled,
}: {
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  disabled: boolean;
}) {
  return (
    <NumberInput
      value={value}
      min={min}
      max={max}
      disabled={disabled}
      onChange={(e) => {
        const parsed = Number(e.target.value);
        if (Number.isNaN(parsed)) return;
        onChange(Math.min(max, Math.max(min, Math.round(parsed))));
      }}
      className="w-28"
    />
  );
}
