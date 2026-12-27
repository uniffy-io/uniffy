import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { useAppSelector } from "@/app/hooks";
import { friendlyErrorMessage } from "@/config";
import { peopleApi } from "@/features/people/api/peopleApi";
import { Notice } from "@/components/ui/notice";
import { SettingGroup, SettingRow, SettingGroupSkeleton } from "@/components/ui/settings";
import { PageSection } from "@/components/ui/page";
import { ToggleSwitch } from "@/components/ui/toggle-switch";

interface PolicyForm {
  directoryEnabled: boolean;
  orgChartEnabled: boolean;
}

export function ProfilePolicySection() {
  const organizationId = useAppSelector((state) => state.auth.currentOrganizationId);

  const [form, setForm] = useState<PolicyForm | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!organizationId) return;
    setLoading(true);
    setError(null);
    try {
      const response = await peopleApi.getProfilePolicy(organizationId);
      const policy = response.policy;
      setForm(
        policy
          ? {
              directoryEnabled: policy.directoryEnabled,
              orgChartEnabled: policy.orgChartEnabled,
            }
          : null,
      );
    } catch (err) {
      setError(
        friendlyErrorMessage(err instanceof Error ? err.message : String(err)) ??
          "Could not load the people policy",
      );
    } finally {
      setLoading(false);
    }
  }, [organizationId]);

  useEffect(() => {
    // eslint-disable-next-line react/react-compiler -- fetch on mount; reload raises the loading flag before awaiting the API
    void reload();
  }, [reload]);

  const save = async (next: PolicyForm) => {
    if (!organizationId || saving) return;
    const previous = form;
    setForm(next);
    setSaving(true);
    try {
      await peopleApi.updateProfilePolicy(organizationId, next);
    } catch (err) {
      setForm(previous);
      toast.error(
        friendlyErrorMessage(err instanceof Error ? err.message : String(err)) ??
          "Could not save the people policy",
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <PageSection title="People pages">
      {error && <Notice tone="danger">{error}</Notice>}

      {loading || !form ? (
        <SettingGroupSkeleton rows={2} />
      ) : (
        <SettingGroup>
          <SettingRow
            title="Directory"
            description="When off, profiles still open from mention chips."
          >
            <ToggleSwitch
              ariaLabel="Directory"
              enabled={form.directoryEnabled}
              onChange={(v) => void save({ ...form, directoryEnabled: v })}
              disabled={saving}
            />
          </SettingRow>
          <SettingRow title="Org chart">
            <ToggleSwitch
              ariaLabel="Org chart"
              enabled={form.orgChartEnabled}
              onChange={(v) => void save({ ...form, orgChartEnabled: v })}
              disabled={saving}
            />
          </SettingRow>
        </SettingGroup>
      )}
    </PageSection>
  );
}
